import {
  AlertTriangle,
  CheckCircle2,
  Copy,
  KeyRound,
  Monitor,
  Play,
  Plug,
  Plus,
  Send,
  Settings,
  ShieldAlert,
  TerminalSquare,
  XCircle,
} from 'lucide-react';
import { FormEvent, KeyboardEvent, useEffect, useMemo, useRef, useState } from 'react';
import {
  deleteSshHost,
  executePlan,
  getAppConfig,
  planCommand,
  saveModelConfig,
  saveSecurityConfig,
  saveSshHost,
  testModelConnection,
  warmupLocalShell,
} from './api';
import { createTranslator, type Language } from './i18n';
import { classifyRisk, isShellLikeInput, matchesPrefixWhitelist, riskLabel, riskRank } from './risk';
import type { AppConfig, CommandPlan, ModelConfig, SshHost, TargetEnvironment, TerminalEntry } from './types';

const localTarget: TargetEnvironment = {
  kind: 'local',
  hostId: null,
  label: 'Local PowerShell',
  shell: 'powerShell',
};

const emptySshHost: SshHost = {
  id: '',
  name: '',
  address: '',
  port: 22,
  username: '',
  authType: 'password',
  password: '',
  privateKeyPath: '',
  defaultShell: 'bash',
  tags: [],
};

export default function App() {
  const [config, setConfig] = useState<AppConfig | null>(null);
  const [target, setTarget] = useState<TargetEnvironment>(localTarget);
  const [input, setInput] = useState('');
  const [entries, setEntries] = useState<TerminalEntry[]>([]);
  const [pendingPlan, setPendingPlan] = useState<CommandPlan | null>(null);
  const [activePanel, setActivePanel] = useState<'preview' | 'settings' | 'ssh'>('preview');
  const [isPlanning, setIsPlanning] = useState(false);
  const [language, setLanguage] = useState<Language>(() => (localStorage.getItem('ai-terminal.language') as Language) || 'zh');
  const [theme, setTheme] = useState<'dark' | 'light'>(() => (localStorage.getItem('ai-terminal.theme') as 'dark' | 'light') || 'dark');
  const [modelStatus, setModelStatus] = useState('');
  const [draftHost, setDraftHost] = useState<SshHost>(emptySshHost);
  const [editedCommand, setEditedCommand] = useState('');
  const streamRef = useRef<HTMLElement | null>(null);
  const t = createTranslator(language);

  useEffect(() => {
    getAppConfig().then(setConfig).catch(console.error);
    warmupLocalShell();
  }, []);

  useEffect(() => {
    localStorage.setItem('ai-terminal.language', language);
  }, [language]);

  useEffect(() => {
    localStorage.setItem('ai-terminal.theme', theme);
  }, [theme]);

  useEffect(() => {
    setModelStatus(t('notTested'));
  }, [language]);

  useEffect(() => {
    const stream = streamRef.current;
    if (stream) {
      stream.scrollTop = stream.scrollHeight;
    }
  }, [entries.length]);

  const targets = useMemo<TargetEnvironment[]>(() => {
    const sshTargets = config?.sshHosts.map((host) => ({
      kind: 'ssh' as const,
      hostId: host.id,
      label: `SSH: ${host.name || host.address}`,
      shell: host.defaultShell,
    })) ?? [];
    return [localTarget, ...sshTargets];
  }, [config?.sshHosts]);

  const activeEntries = entries;
  const inputIsCommand = isShellLikeInput(input);

  async function submitPrompt(event?: FormEvent) {
    event?.preventDefault();
    const prompt = input.trim();
    if (!prompt || !config || isPlanning) {
      return;
    }

    setIsPlanning(true);
    try {
      const plan = inputIsCommand ? createDirectShellPlan(prompt, target, t) : await planCommand({
        prompt,
        target,
        contextSummary: entries.slice(-5).map((entry) => `${entry.prompt} -> ${entry.status}`).join('\n'),
      });
      setInput('');

      const mustConfirm = plan.requiresConfirmation || riskRank(plan.riskLevel) >= riskRank(config.security.confirmationThreshold);
      const prefixAllowed = matchesPrefixWhitelist(plan.command, config.security.autoExecutePrefixes);
      if ((!mustConfirm && config.security.autoExecuteSafe) || prefixAllowed) {
        await runPlan(plan, prompt, false);
      } else {
        setPendingPlan(plan);
        setEditedCommand(plan.command);
        setActivePanel('preview');
        setEntries((current) => [...current, { id: plan.id, prompt, plan, status: 'planned' }]);
      }
    } catch (error) {
      console.error(error);
    } finally {
      setIsPlanning(false);
    }
  }

  async function runPlan(plan: CommandPlan, prompt = plan.intent, confirmed = true) {
    setPendingPlan(null);
    setEntries((current) => {
      const exists = current.some((entry) => entry.id === plan.id);
      if (exists) {
        return current.map((entry) => (entry.id === plan.id ? { ...entry, status: 'running' } : entry));
      }
      return [...current, { id: plan.id, prompt, plan, status: 'running' }];
    });

    try {
      const result = await executePlan({ plan, confirmed });
      setEntries((current) =>
        current.map((entry) =>
          entry.id === plan.id
            ? { ...entry, status: result.exitCode === 0 ? 'succeeded' : 'failed', result }
            : entry,
        ),
      );
    } catch (error) {
      setEntries((current) =>
        current.map((entry) =>
          entry.id === plan.id
            ? { ...entry, status: 'failed', error: error instanceof Error ? error.message : String(error) }
            : entry,
        ),
      );
    }
  }

  function handleInputKeyDown(event: KeyboardEvent<HTMLTextAreaElement>) {
    if (event.key === 'Enter' && !event.shiftKey) {
      event.preventDefault();
      submitPrompt();
    }
  }

  async function updateModel(model: ModelConfig) {
    setConfig(await saveModelConfig(model));
  }

  async function saveHost() {
    if (!draftHost.name.trim() || !draftHost.address.trim() || !draftHost.username.trim()) {
      return;
    }
    setConfig(await saveSshHost(draftHost));
    setDraftHost(emptySshHost);
  }

  if (!config) {
    return <div className="loading">{t('loading')}</div>;
  }

  return (
    <div className={`app-shell theme-${theme}`}>
      <aside className="sidebar">
        <div className="brand">
          <TerminalSquare size={24} />
          <div>
            <strong>AI Terminal</strong>
            <span>PowerShell + SSH</span>
          </div>
        </div>

        <section className="side-section">
          <header>{t('sessions')}</header>
          {targets.map((item) => (
            <button
              key={`${item.kind}-${item.hostId ?? 'local'}`}
              className={item.label === target.label ? 'side-item active' : 'side-item'}
              onClick={() => setTarget(item)}
            >
              {item.kind === 'local' ? <Monitor size={16} /> : <Plug size={16} />}
              <span>{item.label}</span>
            </button>
          ))}
        </section>

        <section className="side-section">
          <header>{t('control')}</header>
          <button className={activePanel === 'preview' ? 'side-item active' : 'side-item'} onClick={() => setActivePanel('preview')}>
            <ShieldAlert size={16} />
            <span>{t('commandPreview')}</span>
          </button>
          <button className={activePanel === 'ssh' ? 'side-item active' : 'side-item'} onClick={() => setActivePanel('ssh')}>
            <KeyRound size={16} />
            <span>{t('sshHosts')}</span>
          </button>
          <button className={activePanel === 'settings' ? 'side-item active' : 'side-item'} onClick={() => setActivePanel('settings')}>
            <Settings size={16} />
            <span>{t('settings')}</span>
          </button>
        </section>

        <div className="status-card">
          <span>{t('model')}</span>
          <strong>{config.model.model}</strong>
          <small>{modelStatus || t('notTested')}</small>
        </div>
      </aside>

      <main className="workspace">
        <header className="workspace-header">
          <div>
            <span className="eyebrow">{t('currentEnvironment')}</span>
            <h1>{target.label}</h1>
          </div>
          <div className="header-actions">
            <button className="ghost" onClick={() => {
              setEntries([]);
              setPendingPlan(null);
            }}>{t('newSession')}</button>
            <select className="language-select" value={language} onChange={(event) => setLanguage(event.target.value as Language)}>
              <option value="zh">中文</option>
              <option value="en">English</option>
            </select>
            <button
              className={`theme-switch ${theme === 'light' ? 'light' : 'dark'}`}
              type="button"
              onClick={() => setTheme((current) => (current === 'dark' ? 'light' : 'dark'))}
              aria-pressed={theme === 'light'}
            >
              <span />
              {theme === 'light' ? t('lightMode') : t('darkMode')}
            </button>
            <span className="pill">{target.shell === 'powerShell' ? 'PowerShell' : 'Bash'}</span>
            <span className="pill success">{config.security.autoExecuteSafe ? t('safeAutoRunOn') : t('manualMode')}</span>
          </div>
        </header>

        <section className="terminal-stream" ref={streamRef}>
          {activeEntries.length === 0 ? (
            <div className="empty-state">
              <TerminalSquare size={36} />
              <h2>{t('emptyTitle')}</h2>
              <p>{t('emptyBody')}</p>
            </div>
          ) : (
            activeEntries.map((entry) => <TerminalEntryCard key={entry.id} entry={entry} language={language} />)
          )}
        </section>

        <form className="prompt-bar" onSubmit={submitPrompt}>
          <textarea
            value={input}
            onChange={(event) => setInput(event.target.value)}
            onKeyDown={handleInputKeyDown}
            placeholder={t('promptPlaceholder')}
            rows={2}
          />
          <div className={inputIsCommand ? 'input-mode shell' : 'input-mode ai'}>
            {inputIsCommand ? t('shellDetected') : t('aiMode')}
          </div>
          <button type="submit" disabled={isPlanning || !input.trim()}>
            <Send size={18} />
            <span>{isPlanning ? t('planning') : t('send')}</span>
          </button>
        </form>
      </main>

      <aside className="inspector">
        {activePanel === 'preview' && (
          <PreviewPanel
            pendingPlan={pendingPlan}
            editedCommand={editedCommand}
            setEditedCommand={setEditedCommand}
            onRun={(plan) => runPlan(plan, plan.intent, true)}
            onCancel={() => {
              if (pendingPlan) {
                setEntries((current) => current.map((entry) => entry.id === pendingPlan.id ? { ...entry, status: 'cancelled' } : entry));
              }
              setPendingPlan(null);
            }}
            language={language}
          />
        )}
        {activePanel === 'settings' && (
          <SettingsPanel
            config={config}
            modelStatus={modelStatus || t('notTested')}
            setModelStatus={setModelStatus}
            onModelChange={updateModel}
            onSecurityChange={async (security) => setConfig(await saveSecurityConfig(security))}
            language={language}
          />
        )}
        {activePanel === 'ssh' && (
          <SshPanel
            hosts={config.sshHosts}
            draftHost={draftHost}
            setDraftHost={setDraftHost}
            onSave={saveHost}
            onDelete={async (id) => {
              const next = await deleteSshHost(id);
              setConfig(next);
              if (target.hostId === id) {
                setTarget(localTarget);
              }
            }}
            language={language}
          />
        )}
      </aside>
    </div>
  );
}

function createDirectShellPlan(command: string, target: TargetEnvironment, t: ReturnType<typeof createTranslator>): CommandPlan {
  const riskLevel = classifyRisk(command);
  return {
    id: crypto.randomUUID(),
    intent: t('directShellIntent'),
    command,
    shell: target.shell,
    target,
    riskLevel,
    requiresConfirmation: riskLevel !== 'safe',
    explanation: t('directShellExplanation'),
    rollbackHint: riskLevel === 'safe' ? t('readOnlyRollback') : t('directShellRollback'),
    directShellCommand: true,
  };
}

function TerminalEntryCard({ entry, language }: { entry: TerminalEntry; language: Language }) {
  const t = createTranslator(language);
  const statusIcon = entry.status === 'succeeded'
    ? <CheckCircle2 size={16} />
    : entry.status === 'failed'
      ? <XCircle size={16} />
      : entry.status === 'running'
        ? <Play size={16} />
        : <AlertTriangle size={16} />;

  return (
    <article className={`terminal-entry ${entry.status}`}>
      <header>
        <div>
          <span className="entry-prompt">{entry.prompt}</span>
          <code>{entry.plan.command}</code>
        </div>
        <span className={`risk ${entry.plan.riskLevel}`}>{riskLabel(entry.plan.riskLevel, language)}</span>
      </header>
      <div className="entry-meta">
        <span>{statusIcon}{entry.status}</span>
        <span>{entry.plan.target.label}</span>
        {entry.result && <span>{entry.result.durationMs}ms</span>}
      </div>
      {entry.result && (
        <>
          <pre className="terminal-output">{entry.result.stdout || entry.result.stderr || '(no output)'}</pre>
          <div className="result-explain">
            <strong>{t('resultSummary')}</strong>
            <span>{entry.result.exitCode === 0 ? t('commandSucceeded') : t('commandFailed', { code: entry.result.exitCode })}</span>
          </div>
        </>
      )}
      {entry.error && <pre className="terminal-output error">{entry.error}</pre>}
    </article>
  );
}

function PreviewPanel({ pendingPlan, editedCommand, setEditedCommand, onRun, onCancel, language }: {
  pendingPlan: CommandPlan | null;
  editedCommand: string;
  setEditedCommand: (command: string) => void;
  onRun: (plan: CommandPlan) => void;
  onCancel: () => void;
  language: Language;
}) {
  const t = createTranslator(language);
  if (!pendingPlan) {
    return (
      <div className="panel">
        <h2>{t('commandPreview')}</h2>
        <p className="muted">{t('previewEmpty')}</p>
      </div>
    );
  }

  return (
    <div className="panel">
      <h2>{t('commandPreview')}</h2>
      <div className={`risk-banner ${pendingPlan.riskLevel}`}>
        <ShieldAlert size={18} />
        <span>{riskLabel(pendingPlan.riskLevel, language)}</span>
      </div>
      <label>{t('intent')}</label>
      <p>{pendingPlan.intent}</p>
      <label>{t('command')}</label>
      <textarea className="command-editor" value={editedCommand} onChange={(event) => setEditedCommand(event.target.value)} rows={4} />
      <label>{t('whyCommand')}</label>
      <p>{pendingPlan.explanation}</p>
      <label>{t('impactRollback')}</label>
      <p>{pendingPlan.rollbackHint || t('noRollback')}</p>
      <div className="button-row">
        <button className="primary" onClick={() => onRun({ ...pendingPlan, command: editedCommand })}><Play size={16} />{t('runOnce')}</button>
        <button onClick={() => navigator.clipboard.writeText(editedCommand)}><Copy size={16} />{t('copyCommand')}</button>
        <button onClick={onCancel}>{t('cancel')}</button>
      </div>
    </div>
  );
}

function SettingsPanel({ config, modelStatus, setModelStatus, onModelChange, onSecurityChange, language }: {
  config: AppConfig;
  modelStatus: string;
  setModelStatus: (status: string) => void;
  onModelChange: (model: ModelConfig) => void;
  onSecurityChange: (security: AppConfig['security']) => void;
  language: Language;
}) {
  const [draft, setDraft] = useState(config.model);
  const t = createTranslator(language);

  useEffect(() => setDraft(config.model), [config.model]);

  return (
    <div className="panel">
      <h2>{t('settings')}</h2>
      <label>{t('baseUrl')}</label>
      <input value={draft.baseUrl} onChange={(event) => setDraft({ ...draft, baseUrl: event.target.value })} />
      <label>{t('apiKey')}</label>
      <input type="password" value={draft.apiKey} onChange={(event) => setDraft({ ...draft, apiKey: event.target.value })} />
      <label>{t('model')}</label>
      <input value={draft.model} onChange={(event) => setDraft({ ...draft, model: event.target.value })} />
      <div className="two-column">
        <div>
          <label>{t('temperature')}</label>
          <input type="number" min="0" max="2" step="0.1" value={draft.temperature} onChange={(event) => setDraft({ ...draft, temperature: Number(event.target.value) })} />
        </div>
        <div>
          <label>{t('timeout')}</label>
          <input type="number" min="5" value={draft.timeoutSeconds} onChange={(event) => setDraft({ ...draft, timeoutSeconds: Number(event.target.value) })} />
        </div>
      </div>
      <div className="button-row">
        <button className="primary" onClick={() => onModelChange(draft)}>{t('saveModel')}</button>
        <button onClick={async () => {
          setModelStatus(t('testing'));
          setModelStatus(await testModelConnection().catch((error) => String(error)));
        }}>{t('testConnection')}</button>
      </div>
      <p className="muted">{modelStatus}</p>
      <div className="setting-line">
        <span>{t('autoRunSafe')}</span>
        <input
          type="checkbox"
          checked={config.security.autoExecuteSafe}
          onChange={(event) => onSecurityChange({ ...config.security, autoExecuteSafe: event.target.checked })}
        />
      </div>
      <label>{t('autoRunPrefixes')}</label>
      <textarea
        value={config.security.autoExecutePrefixes.join('\n')}
        onChange={(event) => onSecurityChange({
          ...config.security,
          autoExecutePrefixes: event.target.value.split('\n').map((item) => item.trim()).filter(Boolean),
        })}
        rows={4}
      />
    </div>
  );
}

function SshPanel({ hosts, draftHost, setDraftHost, onSave, onDelete, language }: {
  hosts: SshHost[];
  draftHost: SshHost;
  setDraftHost: (host: SshHost) => void;
  onSave: () => void;
  onDelete: (id: string) => void;
  language: Language;
}) {
  const t = createTranslator(language);
  return (
    <div className="panel">
      <h2>{t('sshHosts')}</h2>
      <label>{t('name')}</label>
      <input value={draftHost.name} onChange={(event) => setDraftHost({ ...draftHost, name: event.target.value })} />
      <label>{t('address')}</label>
      <input value={draftHost.address} onChange={(event) => setDraftHost({ ...draftHost, address: event.target.value })} />
      <div className="two-column">
        <div>
          <label>{t('port')}</label>
          <input type="number" value={draftHost.port} onChange={(event) => setDraftHost({ ...draftHost, port: Number(event.target.value) })} />
        </div>
        <div>
          <label>{t('user')}</label>
          <input value={draftHost.username} onChange={(event) => setDraftHost({ ...draftHost, username: event.target.value })} />
        </div>
      </div>
      <label>{t('defaultShell')}</label>
      <select value={draftHost.defaultShell} onChange={(event) => setDraftHost({ ...draftHost, defaultShell: event.target.value as SshHost['defaultShell'] })}>
        <option value="bash">Bash</option>
        <option value="powerShell">PowerShell</option>
      </select>
      <label>{t('auth')}</label>
      <select value={draftHost.authType} onChange={(event) => setDraftHost({ ...draftHost, authType: event.target.value as SshHost['authType'] })}>
        <option value="password">{t('password')}</option>
        <option value="privateKey">{t('privateKey')}</option>
      </select>
      {draftHost.authType === 'password' ? (
        <>
          <label>{t('password')}</label>
          <input type="password" value={draftHost.password ?? ''} onChange={(event) => setDraftHost({ ...draftHost, password: event.target.value })} />
        </>
      ) : (
        <>
          <label>{t('privateKeyPath')}</label>
          <input value={draftHost.privateKeyPath ?? ''} onChange={(event) => setDraftHost({ ...draftHost, privateKeyPath: event.target.value })} />
        </>
      )}
      <button className="primary full" onClick={onSave}><Plus size={16} />{t('saveSshHost')}</button>

      <div className="host-list">
        {hosts.map((host) => (
          <div className="host-item" key={host.id}>
            <div>
              <strong>{host.name}</strong>
              <span>{host.username}@{host.address}:{host.port}</span>
            </div>
            <button onClick={() => onDelete(host.id)}>{t('delete')}</button>
          </div>
        ))}
      </div>
    </div>
  );
}
