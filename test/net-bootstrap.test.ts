import { describe, expect, it } from 'vitest';
import { planNetBootstrap, proxyEnvVar, type NetBootstrapCaps } from '../src/util/net-bootstrap.js';

const caps = (over: Partial<NetBootstrapCaps> = {}): NetBootstrapCaps => ({
  execArgv: [],
  env: {},
  canSetCA: true,
  canGetCA: true,
  systemCAFlag: true,
  envProxyFlag: true,
  ...over,
});

describe('planNetBootstrap', () => {
  it('merges system CAs in-process on modern Node with a clean env', () => {
    expect(planNetBootstrap(caps())).toEqual({ mergeSystemCA: true, reexecFlags: [] });
  });

  it('does nothing when --use-system-ca is already active', () => {
    expect(planNetBootstrap(caps({ execArgv: ['--use-system-ca'] }))).toEqual({
      mergeSystemCA: false,
      reexecFlags: [],
    });
  });

  it('respects the MANTIS_NO_SYSTEM_CA opt-out', () => {
    expect(planNetBootstrap(caps({ env: { MANTIS_NO_SYSTEM_CA: '1' } }))).toEqual({
      mergeSystemCA: false,
      reexecFlags: [],
    });
  });

  it('re-execs with --use-system-ca when the runtime API is missing (Node 22/23)', () => {
    expect(planNetBootstrap(caps({ canSetCA: false }))).toEqual({
      mergeSystemCA: false,
      reexecFlags: ['--use-system-ca'],
    });
  });

  it('does nothing when neither the runtime API nor the flag exists', () => {
    expect(planNetBootstrap(caps({ canSetCA: false, systemCAFlag: false }))).toEqual({
      mergeSystemCA: false,
      reexecFlags: [],
    });
  });

  it('never re-execs twice (loop guard)', () => {
    expect(
      planNetBootstrap(caps({ canSetCA: false, env: { MANTIS_NET_REEXEC: '1' } })),
    ).toEqual({ mergeSystemCA: false, reexecFlags: [] });
  });

  it('re-execs with proxy + CA flags when proxy env vars are set', () => {
    expect(planNetBootstrap(caps({ env: { HTTPS_PROXY: 'http://proxy:8080' } }))).toEqual({
      mergeSystemCA: false,
      reexecFlags: ['--use-env-proxy', '--use-system-ca'],
    });
  });

  it('honors lowercase proxy vars', () => {
    const plan = planNetBootstrap(caps({ env: { https_proxy: 'http://proxy:8080' } }));
    expect(plan.reexecFlags).toContain('--use-env-proxy');
  });

  it('proxy re-exec omits the CA flag when CAs are opted out', () => {
    expect(
      planNetBootstrap(
        caps({ env: { HTTPS_PROXY: 'http://proxy:8080', MANTIS_NO_SYSTEM_CA: '1' } }),
      ),
    ).toEqual({ mergeSystemCA: false, reexecFlags: ['--use-env-proxy'] });
  });

  it('falls back to CA merge when Node has no --use-env-proxy', () => {
    expect(
      planNetBootstrap(caps({ env: { HTTPS_PROXY: 'http://proxy:8080' }, envProxyFlag: false })),
    ).toEqual({ mergeSystemCA: true, reexecFlags: [] });
  });

  it('leaves proxy handling alone when NODE_USE_ENV_PROXY is already set by the user', () => {
    expect(
      planNetBootstrap(
        caps({ env: { HTTPS_PROXY: 'http://proxy:8080', NODE_USE_ENV_PROXY: '0' } }),
      ),
    ).toEqual({ mergeSystemCA: true, reexecFlags: [] });
  });

  it('respects the MANTIS_NO_ENV_PROXY opt-out', () => {
    expect(
      planNetBootstrap(
        caps({ env: { HTTPS_PROXY: 'http://proxy:8080', MANTIS_NO_ENV_PROXY: '1' } }),
      ),
    ).toEqual({ mergeSystemCA: true, reexecFlags: [] });
  });

  it('in the re-exec child (proxy flag active) still merges CAs in-process', () => {
    // child re-execed for proxy only, e.g. when --use-system-ca was unsupported
    expect(
      planNetBootstrap(
        caps({
          execArgv: ['--use-env-proxy'],
          env: { HTTPS_PROXY: 'http://proxy:8080', MANTIS_NET_REEXEC: '1' },
        }),
      ),
    ).toEqual({ mergeSystemCA: true, reexecFlags: [] });
  });
});

describe('proxyEnvVar', () => {
  it('finds the first set proxy var', () => {
    expect(proxyEnvVar({ HTTP_PROXY: 'x' })).toBe('HTTP_PROXY');
    expect(proxyEnvVar({})).toBeUndefined();
    expect(proxyEnvVar({ HTTPS_PROXY: undefined })).toBeUndefined();
  });
});
