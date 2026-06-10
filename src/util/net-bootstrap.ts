import { spawnSync } from 'node:child_process';
import tls from 'node:tls';

/**
 * Node's fetch trusts only its bundled Mozilla CA list — not the OS trust
 * store — and ignores HTTP(S)_PROXY env vars. On corporate networks with TLS
 * interception (the MITM root cert lives in the system keychain) every HTTPS
 * request fails, while curl and most non-Node tools work fine.
 *
 * This module closes that gap at CLI startup:
 *   - merge the system CA store into the default via tls.setDefaultCACertificates
 *     (Node >= 24.4), or re-exec once with --use-system-ca on older Node
 *   - re-exec with --use-env-proxy when proxy env vars are set and Node has the flag
 *
 * Opt-outs: MANTIS_NO_SYSTEM_CA=1, MANTIS_NO_ENV_PROXY=1.
 * Library consumers are never affected implicitly — only the CLI (and anyone
 * who explicitly calls bootstrapNetwork()) runs this.
 */

export interface NetBootstrapCaps {
  execArgv: string[];
  env: Record<string, string | undefined>;
  /** tls.setDefaultCACertificates exists (Node >= 24.4). */
  canSetCA: boolean;
  /** tls.getCACertificates exists (Node >= 22.15). */
  canGetCA: boolean;
  /** this node recognizes --use-system-ca. */
  systemCAFlag: boolean;
  /** this node recognizes --use-env-proxy. */
  envProxyFlag: boolean;
}

export interface NetBootstrapPlan {
  /** Merge system CAs into the default store in-process. */
  mergeSystemCA: boolean;
  /** Re-exec node with these extra flags (empty = no re-exec). */
  reexecFlags: string[];
}

const PROXY_VARS = ['HTTPS_PROXY', 'HTTP_PROXY', 'https_proxy', 'http_proxy'] as const;

export function proxyEnvVar(env: Record<string, string | undefined>): string | undefined {
  return PROXY_VARS.find((k) => env[k]);
}

export function planNetBootstrap(caps: NetBootstrapCaps): NetBootstrapPlan {
  const { env, execArgv } = caps;
  const reexecGuard = env.MANTIS_NET_REEXEC === '1';

  const wantCA =
    env.MANTIS_NO_SYSTEM_CA !== '1' && !execArgv.includes('--use-system-ca');
  const wantProxy =
    env.MANTIS_NO_ENV_PROXY !== '1' &&
    proxyEnvVar(env) !== undefined &&
    caps.envProxyFlag &&
    env.NODE_USE_ENV_PROXY === undefined &&
    !execArgv.includes('--use-env-proxy');

  // Proxy support only exists as a startup flag, so it forces a re-exec; ride
  // the same re-exec for CAs when the flag is available.
  if (wantProxy && !reexecGuard) {
    const flags = ['--use-env-proxy'];
    if (wantCA && caps.systemCAFlag) flags.push('--use-system-ca');
    return { mergeSystemCA: false, reexecFlags: flags };
  }

  if (wantCA) {
    if (caps.canSetCA && caps.canGetCA) return { mergeSystemCA: true, reexecFlags: [] };
    if (caps.systemCAFlag && !reexecGuard) {
      return { mergeSystemCA: false, reexecFlags: ['--use-system-ca'] };
    }
  }
  return { mergeSystemCA: false, reexecFlags: [] };
}

function detectCaps(): NetBootstrapCaps {
  const t = tls as unknown as {
    getCACertificates?: (type?: string) => string[];
    setDefaultCACertificates?: (certs: readonly string[]) => void;
  };
  return {
    execArgv: process.execArgv,
    env: process.env,
    canSetCA: typeof t.setDefaultCACertificates === 'function',
    canGetCA: typeof t.getCACertificates === 'function',
    systemCAFlag: process.allowedNodeEnvironmentFlags.has('--use-system-ca'),
    envProxyFlag: process.allowedNodeEnvironmentFlags.has('--use-env-proxy'),
  };
}

/**
 * Apply the bootstrap. May re-exec the whole process (never returns in that
 * case). Returns a list of human-readable actions taken, for the file logger.
 */
export function bootstrapNetwork(): string[] {
  const plan = planNetBootstrap(detectCaps());
  const actions: string[] = [];

  if (plan.reexecFlags.length > 0) {
    const r = spawnSync(
      process.execPath,
      [...plan.reexecFlags, ...process.execArgv, ...process.argv.slice(1)],
      { stdio: 'inherit', env: { ...process.env, MANTIS_NET_REEXEC: '1' } },
    );
    process.exit(r.status ?? (r.signal ? 1 : 0));
  }

  if (plan.mergeSystemCA) {
    const t = tls as unknown as {
      getCACertificates: (type?: string) => string[];
      setDefaultCACertificates: (certs: readonly string[]) => void;
    };
    try {
      const system = t.getCACertificates('system');
      if (system.length > 0) {
        const merged = new Set([...t.getCACertificates('default'), ...system]);
        t.setDefaultCACertificates([...merged]);
        actions.push(`net-bootstrap: merged ${system.length} system CA certs into the TLS trust store`);
      }
    } catch (err) {
      actions.push(
        `net-bootstrap: system CA merge failed: ${err instanceof Error ? err.message : String(err)}`,
      );
    }
  }

  const inherited = ['--use-system-ca', '--use-env-proxy'].filter((f) =>
    process.execArgv.includes(f),
  );
  if (inherited.length > 0) actions.push(`net-bootstrap: running with ${inherited.join(' ')}`);
  return actions;
}
