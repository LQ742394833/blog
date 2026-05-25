import type { Language } from './i18n';
import type { RiskLevel } from './types';

const dangerousPatterns = [
  'remove-item',
  'rm -rf',
  'del /',
  'format',
  'clear-disk',
  'set-acl',
  'chmod 777',
  'chown -r',
  'reg delete',
  'shutdown',
  'restart-computer',
  'mkfs',
  'diskpart',
];

const cautionPatterns = [
  'stop-service',
  'start-service',
  'restart-service',
  'set-itemproperty',
  'new-item',
  'move-item',
  'copy-item',
  'npm install',
  'winget install',
  'choco install',
  'pip install',
  'docker run',
  'docker compose',
  'kubectl apply',
  'systemctl',
  'service ',
];

export function classifyRisk(command: string): RiskLevel {
  const normalized = command.toLowerCase();
  if (dangerousPatterns.some((pattern) => normalized.includes(pattern))) {
    return 'dangerous';
  }
  if (cautionPatterns.some((pattern) => normalized.includes(pattern))) {
    return 'caution';
  }
  return 'safe';
}

export function riskLabel(risk: RiskLevel, language: Language = 'zh') {
  const labels = {
    zh: {
      safe: '低风险',
      caution: '需确认',
      dangerous: '高风险',
    },
    en: {
      safe: 'Low risk',
      caution: 'Needs review',
      dangerous: 'High risk',
    },
  };
  return labels[language][risk];
}

export function riskRank(risk: RiskLevel) {
  return risk === 'safe' ? 0 : risk === 'caution' ? 1 : 2;
}

export function isShellLikeInput(input: string) {
  const trimmed = input.trim();
  if (!trimmed) {
    return false;
  }
  const firstToken = trimmed.split(/\s+/)[0].toLowerCase();
  return [
    'cd',
    'cat',
    'clear',
    'cp',
    'dir',
    'docker',
    'echo',
    'find',
    'git',
    'grep',
    'ipconfig',
    'kubectl',
    'ls',
    'mkdir',
    'more',
    'mv',
    'netstat',
    'npm',
    'ping',
    'pwd',
    'rm',
    'ssh',
    'systemctl',
    'tail',
    'type',
    'where',
    'whoami',
  ].includes(firstToken) || /^[a-z]+-[a-z]+/i.test(firstToken);
}

export function matchesPrefixWhitelist(command: string, prefixes: string[]) {
  const normalized = command.trim().toLowerCase();
  return prefixes.some((prefix) => {
    const cleaned = prefix.trim().toLowerCase();
    return cleaned.length > 0 && normalized.startsWith(cleaned);
  });
}
