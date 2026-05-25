# AI Terminal

AI Terminal is a Windows-first desktop terminal assistant built with Tauri, React, and TypeScript.

## Features

- Natural language to audited terminal command plans.
- Local PowerShell target for Windows 10/11.
- SSH host management with password or private key authentication.
- OpenAI-compatible model configuration.
- Risk levels: `safe`, `caution`, and `dangerous`.
- Safe commands can auto-run; caution and dangerous commands are routed through the preview panel.
- Model API keys and SSH passwords are stored in the system credential store by the Tauri backend.

## Development

Install JavaScript dependencies from the repository root:

```bash
npm install --legacy-peer-deps
```

Run the browser preview:

```bash
npm run ai-terminal:dev
```

Run tests:

```bash
npm run ai-terminal:test
```

Build the frontend:

```bash
npm run ai-terminal:build
```

Run the desktop app after installing the Rust toolchain and Tauri prerequisites:

```bash
npm run tauri:dev -w apps/ai-terminal
```

## Runtime Notes

- Browser preview mode does not execute commands; it returns sample output for UI development.
- Real command execution, SSH, keyring storage, and model requests are handled by the Tauri runtime.
- This MVP stores SSH host metadata in the app config and secrets in the OS credential store.
