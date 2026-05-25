export type ShellKind = 'powerShell' | 'bash';
export type RiskLevel = 'safe' | 'caution' | 'dangerous';
export type TargetKind = 'local' | 'ssh';
export type SshAuthType = 'password' | 'privateKey';

export interface TargetEnvironment {
  kind: TargetKind;
  hostId?: string | null;
  label: string;
  shell: ShellKind;
}

export interface ModelConfig {
  baseUrl: string;
  apiKey: string;
  model: string;
  temperature: number;
  timeoutSeconds: number;
}

export interface SecurityConfig {
  autoExecuteSafe: boolean;
  confirmationThreshold: RiskLevel;
  autoExecutePrefixes: string[];
}

export interface SshHost {
  id: string;
  name: string;
  address: string;
  port: number;
  username: string;
  authType: SshAuthType;
  password?: string | null;
  privateKeyPath?: string | null;
  defaultShell: ShellKind;
  tags: string[];
}

export interface AppConfig {
  model: ModelConfig;
  security: SecurityConfig;
  sshHosts: SshHost[];
}

export interface CommandPlan {
  id: string;
  intent: string;
  command: string;
  shell: ShellKind;
  target: TargetEnvironment;
  riskLevel: RiskLevel;
  requiresConfirmation: boolean;
  explanation: string;
  rollbackHint: string;
  directShellCommand: boolean;
}

export interface ExecutionResult {
  exitCode: number;
  stdout: string;
  stderr: string;
  durationMs: number;
}

export interface TerminalEntry {
  id: string;
  prompt: string;
  plan: CommandPlan;
  status: 'planned' | 'running' | 'succeeded' | 'failed' | 'cancelled';
  result?: ExecutionResult;
  error?: string;
}
