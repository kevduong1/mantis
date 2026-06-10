import { z } from 'zod';
import type { PermissionMode } from '../engine/events.js';
import { effectiveToolProfile, type ModelProfile } from '../providers/profiles.js';
import type { WireTool } from '../providers/types.js';
import type { ToolDef } from './types.js';

const PROFILE_TIERS: Record<'minimal' | 'core' | 'full', string[]> = {
  minimal: ['read', 'write', 'edit', 'edit_lines', 'bash'],
  core: ['read', 'write', 'edit', 'edit_lines', 'bash', 'grep', 'glob', 'outline', 'todo_write'],
  full: ['read', 'write', 'edit', 'edit_lines', 'bash', 'grep', 'glob', 'outline', 'todo_write', 'task'],
};

/** Tools allowed while in plan mode (mutating tools are removed entirely). */
const PLAN_MODE_TOOLS = new Set(['read', 'grep', 'glob', 'outline', 'bash', 'todo_write', 'task', 'exit_plan_mode']);

export class ToolRegistry {
  private tools = new Map<string, ToolDef>();
  private schemaCache = new Map<string, Record<string, unknown>>();

  register(def: ToolDef): void {
    this.tools.set(def.name, def);
  }

  get(name: string): ToolDef | undefined {
    return this.tools.get(name);
  }

  names(): string[] {
    return [...this.tools.keys()];
  }

  /** Tool names a model profile exposes (before mode filtering). */
  profileToolNames(profile: ModelProfile): string[] {
    const tier = effectiveToolProfile(profile);
    const wanted = Array.isArray(tier) ? tier : PROFILE_TIERS[tier];
    return wanted.filter((name) => this.tools.has(name));
  }

  /** Tool names actually exposed for a profile + mode (plan filters mutations). */
  exposedToolNames(profile: ModelProfile, mode: PermissionMode): string[] {
    let names = this.profileToolNames(profile);
    if (mode === 'plan') {
      names = names.filter((n) => PLAN_MODE_TOOLS.has(n));
      if (this.tools.has('exit_plan_mode')) names.push('exit_plan_mode');
    } else {
      names = names.filter((n) => n !== 'exit_plan_mode');
    }
    return names;
  }

  /** Wire-format tool list for a request, filtered by profile and mode. */
  wireTools(profile: ModelProfile, mode: PermissionMode): WireTool[] {
    return this.exposedToolNames(profile, mode).map((name) => this.toWireTool(this.tools.get(name) as ToolDef));
  }

  private toWireTool(def: ToolDef): WireTool {
    let parameters = this.schemaCache.get(def.name);
    if (!parameters) {
      parameters = z.toJSONSchema(def.schema) as Record<string, unknown>;
      delete parameters.$schema;
      this.schemaCache.set(def.name, parameters);
    }
    return { name: def.name, description: def.description, parameters };
  }
}
