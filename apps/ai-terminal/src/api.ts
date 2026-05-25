import { invoke } from '@tauri-apps/api/core';
import type {
  AppConfig,
  CommandPlan,
  ExecutionResult,
  ModelConfig,
  SecurityConfig,
  SshHost,
  TargetEnvironment,
} from './types';

export interface PlanCommandRequest {
  prompt: string;
  target: TargetEnvironment;
  contextSummary: string;
}

export interface ExecuteRequest {
  plan: CommandPlan;
  confirmed: boolean;
}

const browserConfigKey = 'llcoding.ai-terminal.config';

const defaultConfig: AppConfig = {
  model: {
    baseUrl: 'https://api.openai.com/v1',
    apiKey: '',
    model: 'gpt-4.1-mini',
    temperature: 0.1,
    timeoutSeconds: 30,
  },
  security: {
    autoExecuteSafe: true,
    confirmationThreshold: 'caution',
    autoExecutePrefixes: ['git status', 'npm run'],
  },
  sshHosts: [],
};

function isTauriRuntime() {
  return typeof window !== 'undefined' && '__TAURI_INTERNALS__' in window;
}

function getBrowserConfig(): AppConfig {
  const raw = localStorage.getItem(browserConfigKey);
  if (!raw) {
    return defaultConfig;
  }
  try {
    return { ...defaultConfig, ...JSON.parse(raw) };
  } catch {
    return defaultConfig;
  }
}

function setBrowserConfig(config: AppConfig) {
  localStorage.setItem(browserConfigKey, JSON.stringify(config));
}

export async function getAppConfig(): Promise<AppConfig> {
  if (isTauriRuntime()) {
    return invoke<AppConfig>('get_app_config');
  }
  return getBrowserConfig();
}

export async function saveModelConfig(model: ModelConfig): Promise<AppConfig> {
  if (isTauriRuntime()) {
    return invoke<AppConfig>('save_model_config', { model });
  }
  const config = { ...getBrowserConfig(), model };
  setBrowserConfig(config);
  return config;
}

export async function saveSecurityConfig(security: SecurityConfig): Promise<AppConfig> {
  if (isTauriRuntime()) {
    return invoke<AppConfig>('save_security_config', { security });
  }
  const config = { ...getBrowserConfig(), security };
  setBrowserConfig(config);
  return config;
}

export async function saveSshHost(host: SshHost): Promise<AppConfig> {
  if (isTauriRuntime()) {
    return invoke<AppConfig>('save_ssh_host', { host });
  }
  const config = getBrowserConfig();
  const id = host.id || crypto.randomUUID();
  const nextHost = { ...host, id };
  const index = config.sshHosts.findIndex((item) => item.id === id);
  const sshHosts = [...config.sshHosts];
  if (index >= 0) {
    sshHosts[index] = nextHost;
  } else {
    sshHosts.push(nextHost);
  }
  const next = { ...config, sshHosts };
  setBrowserConfig(next);
  return next;
}

export async function deleteSshHost(id: string): Promise<AppConfig> {
  if (isTauriRuntime()) {
    return invoke<AppConfig>('delete_ssh_host', { id });
  }
  const config = getBrowserConfig();
  const next = { ...config, sshHosts: config.sshHosts.filter((host) => host.id !== id) };
  setBrowserConfig(next);
  return next;
}

export async function testModelConnection(): Promise<string> {
  if (isTauriRuntime()) {
    return invoke<string>('test_model_connection');
  }
  return 'Browser preview mode: model connection is configured in the Tauri runtime.';
}

export async function planCommand(request: PlanCommandRequest): Promise<CommandPlan> {
  if (isTauriRuntime()) {
    return invoke<CommandPlan>('plan_command', { request });
  }
  const command = request.prompt.includes('8080')
    ? 'Get-NetTCPConnection -LocalPort 8080 | Select-Object LocalAddress,LocalPort,OwningProcess,State'
    : 'Get-Location; Get-ChildItem';
  return {
    id: crypto.randomUUID(),
    intent: request.prompt,
    command,
    shell: request.target.shell,
    target: request.target,
    riskLevel: 'safe',
    requiresConfirmation: false,
    explanation: 'Browser preview generated a safe local sample command.',
    rollbackHint: 'Read-only command; no rollback is expected.',
    directShellCommand: false,
  };
}

export async function executePlan(request: ExecuteRequest): Promise<ExecutionResult> {
  if (isTauriRuntime()) {
    return invoke<ExecutionResult>('execute_plan', { request });
  }
  const response = await fetch('/__dev__/execute', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ command: request.plan.command }),
  });
  if (!response.ok) {
    throw new Error(await response.text());
  }
  return response.json();
}

export async function warmupLocalShell(): Promise<void> {
  if (isTauriRuntime()) {
    return;
  }
  await fetch('/__dev__/warmup').catch(() => undefined);
}
