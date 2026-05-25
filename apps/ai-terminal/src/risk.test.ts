import { describe, expect, it } from 'vitest';
import { classifyRisk, isShellLikeInput, matchesPrefixWhitelist } from './risk';

describe('classifyRisk', () => {
  it('marks read-only PowerShell commands as safe', () => {
    expect(classifyRisk('Get-Process | Select-Object -First 5')).toBe('safe');
    expect(classifyRisk('Get-NetTCPConnection -LocalPort 8080')).toBe('safe');
  });

  it('marks install and service operations as caution', () => {
    expect(classifyRisk('winget install Git.Git')).toBe('caution');
    expect(classifyRisk('Restart-Service Spooler')).toBe('caution');
  });

  it('marks destructive operations as dangerous', () => {
    expect(classifyRisk('Remove-Item C:\\temp -Recurse -Force')).toBe('dangerous');
    expect(classifyRisk('rm -rf /var/log/app')).toBe('dangerous');
  });

  it('detects direct shell-like input', () => {
    expect(isShellLikeInput('git status')).toBe(true);
    expect(isShellLikeInput('Get-Process | Select -First 5')).toBe(true);
    expect(isShellLikeInput('帮我看一下端口')).toBe(false);
  });

  it('matches auto-run prefixes narrowly', () => {
    expect(matchesPrefixWhitelist('npm run build', ['npm run'])).toBe(true);
    expect(matchesPrefixWhitelist('npm install', ['npm run'])).toBe(false);
  });
});
