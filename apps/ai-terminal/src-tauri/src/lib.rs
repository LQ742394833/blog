use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use ssh2::Session;
use std::fs;
use std::io::{Read, Write};
use std::net::TcpStream;
use std::path::PathBuf;
use std::process::Stdio;
use std::sync::Mutex;
use std::time::{Duration, SystemTime, UNIX_EPOCH};
use tauri::State;
use tokio::process::Command;
use tokio::time::timeout;
use uuid::Uuid;

const SERVICE_NAME: &str = "cn.llcoding.ai-terminal";

#[derive(Default)]
struct AppState {
    config: Mutex<AppConfig>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct AppConfig {
    model: ModelConfig,
    security: SecurityConfig,
    ssh_hosts: Vec<SshHost>,
}

impl Default for AppConfig {
    fn default() -> Self {
        Self {
            model: ModelConfig::default(),
            security: SecurityConfig::default(),
            ssh_hosts: Vec::new(),
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct ModelConfig {
    base_url: String,
    api_key: String,
    model: String,
    temperature: f32,
    timeout_seconds: u64,
}

impl Default for ModelConfig {
    fn default() -> Self {
        Self {
            base_url: "https://api.openai.com/v1".to_string(),
            api_key: String::new(),
            model: "gpt-4.1-mini".to_string(),
            temperature: 0.1,
            timeout_seconds: 30,
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct SecurityConfig {
    auto_execute_safe: bool,
    confirmation_threshold: RiskLevel,
    auto_execute_prefixes: Vec<String>,
}

impl Default for SecurityConfig {
    fn default() -> Self {
        Self {
            auto_execute_safe: true,
            confirmation_threshold: RiskLevel::Caution,
            auto_execute_prefixes: vec!["git status".to_string(), "npm run".to_string()],
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct SshHost {
    id: String,
    name: String,
    address: String,
    port: u16,
    username: String,
    auth_type: SshAuthType,
    password: Option<String>,
    private_key_path: Option<String>,
    default_shell: ShellKind,
    tags: Vec<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
enum SshAuthType {
    Password,
    PrivateKey,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
enum ShellKind {
    PowerShell,
    Bash,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq, PartialOrd, Ord)]
#[serde(rename_all = "camelCase")]
enum RiskLevel {
    Safe,
    Caution,
    Dangerous,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct TargetEnvironment {
    kind: TargetKind,
    host_id: Option<String>,
    label: String,
    shell: ShellKind,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
enum TargetKind {
    Local,
    Ssh,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct CommandPlan {
    id: String,
    intent: String,
    command: String,
    shell: ShellKind,
    target: TargetEnvironment,
    risk_level: RiskLevel,
    requires_confirmation: bool,
    explanation: String,
    rollback_hint: String,
    direct_shell_command: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct PlanRequest {
    prompt: String,
    target: TargetEnvironment,
    context_summary: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct ExecuteRequest {
    plan: CommandPlan,
    confirmed: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct ExecutionResult {
    exit_code: i32,
    stdout: String,
    stderr: String,
    duration_ms: u128,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct AuditEntry {
    id: String,
    timestamp: u64,
    natural_language: String,
    command: String,
    target_label: String,
    risk_level: RiskLevel,
    exit_code: Option<i32>,
    result_summary: String,
}

#[tauri::command]
fn get_app_config(state: State<AppState>) -> Result<AppConfig, String> {
    Ok(state.config.lock().map_err(|e| e.to_string())?.clone())
}

#[tauri::command]
fn save_model_config(model: ModelConfig, state: State<AppState>) -> Result<AppConfig, String> {
    if !model.api_key.trim().is_empty() {
        write_secret("model-api-key", &model.api_key)?;
    }
    let mut sanitized = model;
    sanitized.api_key.clear();

    let mut config = state.config.lock().map_err(|e| e.to_string())?;
    config.model = sanitized;
    persist_config(&config)?;
    Ok(config.clone())
}

#[tauri::command]
fn save_security_config(security: SecurityConfig, state: State<AppState>) -> Result<AppConfig, String> {
    let mut config = state.config.lock().map_err(|e| e.to_string())?;
    config.security = security;
    persist_config(&config)?;
    Ok(config.clone())
}

#[tauri::command]
fn list_ssh_hosts(state: State<AppState>) -> Result<Vec<SshHost>, String> {
    Ok(state.config.lock().map_err(|e| e.to_string())?.ssh_hosts.clone())
}

#[tauri::command]
fn save_ssh_host(mut host: SshHost, state: State<AppState>) -> Result<AppConfig, String> {
    if host.id.trim().is_empty() {
        host.id = Uuid::new_v4().to_string();
    }
    if let Some(password) = host.password.as_ref().filter(|value| !value.trim().is_empty()) {
        write_secret(&format!("ssh-password-{}", host.id), password)?;
    }
    host.password = None;

    let mut config = state.config.lock().map_err(|e| e.to_string())?;
    match config.ssh_hosts.iter().position(|existing| existing.id == host.id) {
        Some(index) => config.ssh_hosts[index] = host,
        None => config.ssh_hosts.push(host),
    }
    persist_config(&config)?;
    Ok(config.clone())
}

#[tauri::command]
fn delete_ssh_host(id: String, state: State<AppState>) -> Result<AppConfig, String> {
    let mut config = state.config.lock().map_err(|e| e.to_string())?;
    config.ssh_hosts.retain(|host| host.id != id);
    persist_config(&config)?;
    Ok(config.clone())
}

#[tauri::command]
async fn test_model_connection(state: State<'_, AppState>) -> Result<String, String> {
    let mut model = state.config.lock().map_err(|e| e.to_string())?.model.clone();
    model.api_key = read_secret("model-api-key").unwrap_or_default();
    if model.api_key.trim().is_empty() {
        return Err("API Key is required before testing the model connection.".to_string());
    }

    let client = reqwest::Client::new();
    let url = format!("{}/chat/completions", model.base_url.trim_end_matches('/'));
    let response = client
        .post(url)
        .bearer_auth(model.api_key)
        .json(&json!({
            "model": model.model,
            "temperature": 0,
            "messages": [{"role": "user", "content": "Reply with OK."}]
        }))
        .send()
        .await
        .map_err(|e| e.to_string())?;

    if response.status().is_success() {
        Ok("Model connection succeeded.".to_string())
    } else {
        Err(format!("Model connection failed: {}", response.status()))
    }
}

#[tauri::command]
fn classify_command(command: String) -> RiskLevel {
    classify_risk(&command)
}

#[tauri::command]
async fn plan_command(request: PlanRequest, state: State<'_, AppState>) -> Result<CommandPlan, String> {
    let mut config = state.config.lock().map_err(|e| e.to_string())?.clone();
    config.model.api_key = read_secret("model-api-key").unwrap_or_default();

    let mut plan = if is_shell_like_input(&request.prompt) {
        direct_shell_plan(&request)
    } else if config.model.api_key.trim().is_empty() {
        fallback_plan(&request)
    } else {
        request_model_plan(&config.model, &request).await.unwrap_or_else(|_| fallback_plan(&request))
    };

    let computed_risk = classify_risk(&plan.command);
    if computed_risk > plan.risk_level {
        plan.risk_level = computed_risk;
    }
    let prefix_allowed = matches_prefix_whitelist(&plan.command, &config.security.auto_execute_prefixes);
    plan.requires_confirmation = plan.risk_level >= config.security.confirmation_threshold && !prefix_allowed;
    plan.shell = request.target.shell.clone();
    plan.target = request.target;

    Ok(plan)
}

#[tauri::command]
async fn execute_plan(request: ExecuteRequest, state: State<'_, AppState>) -> Result<ExecutionResult, String> {
    if request.plan.requires_confirmation && !request.confirmed {
        return Err("This command requires explicit confirmation.".to_string());
    }

    let started = SystemTime::now();
    let result = match request.plan.target.kind {
        TargetKind::Local => execute_local_powershell(&request.plan.command).await,
        TargetKind::Ssh => {
            let config = state.config.lock().map_err(|e| e.to_string())?.clone();
            let host_id = request
                .plan
                .target
                .host_id
                .clone()
                .ok_or_else(|| "SSH target is missing host id.".to_string())?;
            let host = config
                .ssh_hosts
                .iter()
                .find(|item| item.id == host_id)
                .cloned()
                .ok_or_else(|| "SSH host not found.".to_string())?;
            let mut host = host;
            if matches!(host.auth_type, SshAuthType::Password) {
                host.password = read_secret(&format!("ssh-password-{}", host.id));
            }
            execute_ssh_command(host, request.plan.command.clone()).await
        }
    }?;

    append_audit(AuditEntry {
        id: request.plan.id.clone(),
        timestamp: now_secs(),
        natural_language: request.plan.intent.clone(),
        command: request.plan.command.clone(),
        target_label: request.plan.target.label.clone(),
        risk_level: request.plan.risk_level.clone(),
        exit_code: Some(result.exit_code),
        result_summary: summarize_result(&result),
    })?;

    let _duration = started.elapsed().unwrap_or_default();
    Ok(result)
}

async fn request_model_plan(model: &ModelConfig, request: &PlanRequest) -> Result<CommandPlan, String> {
    let client = reqwest::Client::new();
    let url = format!("{}/chat/completions", model.base_url.trim_end_matches('/'));
    let system_prompt = r#"You are a terminal command planner. Return only strict JSON with fields:
intent, command, shell, target, riskLevel, requiresConfirmation, explanation, rollbackHint, directShellCommand.
Use PowerShell for local Windows. Use bash only when the target shell is bash. Never include markdown."#;
    let user_prompt = format!(
        "Task: {}\nTarget: {}\nShell: {:?}\nContext: {}",
        request.prompt, request.target.label, request.target.shell, request.context_summary
    );

    let response = timeout(
        Duration::from_secs(model.timeout_seconds),
        client
            .post(url)
            .bearer_auth(&model.api_key)
            .json(&json!({
                "model": model.model,
                "temperature": model.temperature,
                "messages": [
                    {"role": "system", "content": system_prompt},
                    {"role": "user", "content": user_prompt}
                ]
            }))
            .send(),
    )
    .await
    .map_err(|_| "Model request timed out.".to_string())?
    .map_err(|e| e.to_string())?;

    let body: Value = response.json().await.map_err(|e| e.to_string())?;
    let content = body["choices"][0]["message"]["content"]
        .as_str()
        .ok_or_else(|| "Model response did not include message content.".to_string())?;
    let value: Value = serde_json::from_str(content).map_err(|e| e.to_string())?;
    let risk_level = parse_risk(value["riskLevel"].as_str().unwrap_or("caution"));
    let shell = parse_shell(value["shell"].as_str().unwrap_or("powerShell"));

    Ok(CommandPlan {
        id: Uuid::new_v4().to_string(),
        intent: required_string(&value, "intent")?,
        command: required_string(&value, "command")?,
        shell,
        target: request.target.clone(),
        risk_level,
        requires_confirmation: value["requiresConfirmation"].as_bool().unwrap_or(true),
        explanation: required_string(&value, "explanation")?,
        rollback_hint: value["rollbackHint"].as_str().unwrap_or("").to_string(),
        direct_shell_command: value["directShellCommand"].as_bool().unwrap_or(false),
    })
}

fn direct_shell_plan(request: &PlanRequest) -> CommandPlan {
    let risk_level = classify_risk(&request.prompt);
    CommandPlan {
        id: Uuid::new_v4().to_string(),
        intent: "Direct shell command".to_string(),
        command: request.prompt.trim().to_string(),
        shell: request.target.shell.clone(),
        target: request.target.clone(),
        requires_confirmation: risk_level >= RiskLevel::Caution,
        risk_level,
        explanation: "The input already looks like a shell command, so it will be reviewed and executed without asking the model to rewrite it.".to_string(),
        rollback_hint: "Review the command impact before running if it changes files, services, permissions, or network state.".to_string(),
        direct_shell_command: true,
    }
}

fn fallback_plan(request: &PlanRequest) -> CommandPlan {
    let prompt = request.prompt.to_lowercase();
    let command = if prompt.contains("8080") || prompt.contains("端口") || prompt.contains("port") {
        match request.target.shell {
            ShellKind::PowerShell => "Get-NetTCPConnection -LocalPort 8080 | Select-Object LocalAddress,LocalPort,OwningProcess,State; Get-Process -Id (Get-NetTCPConnection -LocalPort 8080).OwningProcess".to_string(),
            ShellKind::Bash => "lsof -i :8080 || ss -ltnp 'sport = :8080'".to_string(),
        }
    } else if prompt.contains("进程") || prompt.contains("process") {
        match request.target.shell {
            ShellKind::PowerShell => "Get-Process | Sort-Object CPU -Descending | Select-Object -First 20".to_string(),
            ShellKind::Bash => "ps aux --sort=-%cpu | head -20".to_string(),
        }
    } else if prompt.contains("磁盘") || prompt.contains("disk") {
        match request.target.shell {
            ShellKind::PowerShell => "Get-PSDrive -PSProvider FileSystem".to_string(),
            ShellKind::Bash => "df -h".to_string(),
        }
    } else {
        match request.target.shell {
            ShellKind::PowerShell => "Get-Location; Get-ChildItem".to_string(),
            ShellKind::Bash => "pwd; ls -la".to_string(),
        }
    };
    let risk_level = classify_risk(&command);

    CommandPlan {
        id: Uuid::new_v4().to_string(),
        intent: request.prompt.clone(),
        command,
        shell: request.target.shell.clone(),
        target: request.target.clone(),
        requires_confirmation: risk_level >= RiskLevel::Caution,
        risk_level,
        explanation: "Generated from a local fallback planner because no model configuration is available or the model response failed validation.".to_string(),
        rollback_hint: "Read-only command; no rollback is expected.".to_string(),
        direct_shell_command: false,
    }
}

fn is_shell_like_input(input: &str) -> bool {
    let trimmed = input.trim();
    if trimmed.is_empty() {
        return false;
    }
    let first_token = trimmed.split_whitespace().next().unwrap_or("").to_lowercase();
    let known = [
        "cd", "cat", "clear", "cp", "dir", "docker", "echo", "find", "git", "grep",
        "ipconfig", "kubectl", "ls", "mkdir", "more", "mv", "netstat", "npm", "ping",
        "pwd", "rm", "ssh", "systemctl", "tail", "type", "where", "whoami",
    ];
    known.contains(&first_token.as_str()) || first_token.contains('-')
}

fn matches_prefix_whitelist(command: &str, prefixes: &[String]) -> bool {
    let normalized = command.trim().to_lowercase();
    prefixes.iter().any(|prefix| {
        let cleaned = prefix.trim().to_lowercase();
        !cleaned.is_empty() && normalized.starts_with(&cleaned)
    })
}

fn classify_risk(command: &str) -> RiskLevel {
    let normalized = command.to_lowercase();
    let dangerous = [
        "remove-item", "rm -rf", "del /", "format", "clear-disk", "set-acl", "chmod 777",
        "chown -r", "reg delete", "shutdown", "restart-computer", "mkfs", "diskpart",
    ];
    let caution = [
        "stop-service", "start-service", "restart-service", "set-itemproperty", "new-item",
        "move-item", "copy-item", "npm install", "winget install", "choco install", "pip install",
        "docker run", "docker compose", "kubectl apply", "systemctl", "service ",
    ];

    if dangerous.iter().any(|needle| normalized.contains(needle)) {
        RiskLevel::Dangerous
    } else if caution.iter().any(|needle| normalized.contains(needle)) {
        RiskLevel::Caution
    } else {
        RiskLevel::Safe
    }
}

async fn execute_local_powershell(command: &str) -> Result<ExecutionResult, String> {
    let started = SystemTime::now();
    let output = timeout(
        Duration::from_secs(120),
        Command::new("powershell")
            .arg("-NoProfile")
            .arg("-ExecutionPolicy")
            .arg("Bypass")
            .arg("-Command")
            .arg(command)
            .stdout(Stdio::piped())
            .stderr(Stdio::piped())
            .output(),
    )
    .await
    .map_err(|_| "Command timed out after 120 seconds.".to_string())?
    .map_err(|e| e.to_string())?;

    Ok(ExecutionResult {
        exit_code: output.status.code().unwrap_or(-1),
        stdout: String::from_utf8_lossy(&output.stdout).to_string(),
        stderr: String::from_utf8_lossy(&output.stderr).to_string(),
        duration_ms: started.elapsed().unwrap_or_default().as_millis(),
    })
}

async fn execute_ssh_command(host: SshHost, command: String) -> Result<ExecutionResult, String> {
    tokio::task::spawn_blocking(move || {
        let started = SystemTime::now();
        let tcp = TcpStream::connect(format!("{}:{}", host.address, host.port)).map_err(|e| e.to_string())?;
        let mut session = Session::new().map_err(|e| e.to_string())?;
        session.set_tcp_stream(tcp);
        session.handshake().map_err(|e| e.to_string())?;

        match host.auth_type {
            SshAuthType::Password => {
                let password = host.password.unwrap_or_default();
                session.userauth_password(&host.username, &password).map_err(|e| e.to_string())?;
            }
            SshAuthType::PrivateKey => {
                let path = host.private_key_path.ok_or_else(|| "Private key path is required.".to_string())?;
                session
                    .userauth_pubkey_file(&host.username, None, std::path::Path::new(&path), host.password.as_deref())
                    .map_err(|e| e.to_string())?;
            }
        }

        let mut channel = session.channel_session().map_err(|e| e.to_string())?;
        channel.exec(&command).map_err(|e| e.to_string())?;
        let mut stdout = String::new();
        channel.read_to_string(&mut stdout).map_err(|e| e.to_string())?;
        let mut stderr = String::new();
        channel.stderr().read_to_string(&mut stderr).map_err(|e| e.to_string())?;
        channel.wait_close().map_err(|e| e.to_string())?;

        Ok(ExecutionResult {
            exit_code: channel.exit_status().unwrap_or(-1),
            stdout,
            stderr,
            duration_ms: started.elapsed().unwrap_or_default().as_millis(),
        })
    })
    .await
    .map_err(|e| e.to_string())?
}

fn config_path() -> Result<PathBuf, String> {
    let base = dirs::config_dir().ok_or_else(|| "Unable to resolve config directory.".to_string())?;
    Ok(base.join("llcoding-ai-terminal").join("config.json"))
}

fn audit_path() -> Result<PathBuf, String> {
    let base = dirs::data_dir().ok_or_else(|| "Unable to resolve data directory.".to_string())?;
    Ok(base.join("llcoding-ai-terminal").join("audit.jsonl"))
}

fn load_config() -> AppConfig {
    let Ok(path) = config_path() else {
        return AppConfig::default();
    };
    fs::read_to_string(path)
        .ok()
        .and_then(|content| serde_json::from_str(&content).ok())
        .unwrap_or_default()
}

fn persist_config(config: &AppConfig) -> Result<(), String> {
    let path = config_path()?;
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent).map_err(|e| e.to_string())?;
    }
    let content = serde_json::to_string_pretty(config).map_err(|e| e.to_string())?;
    fs::write(path, content).map_err(|e| e.to_string())
}

fn append_audit(entry: AuditEntry) -> Result<(), String> {
    let path = audit_path()?;
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent).map_err(|e| e.to_string())?;
    }
    let mut line = serde_json::to_string(&entry).map_err(|e| e.to_string())?;
    line.push('\n');
    fs::OpenOptions::new()
        .create(true)
        .append(true)
        .open(path)
        .and_then(|mut file| file.write_all(line.as_bytes()))
        .map_err(|e| e.to_string())
}

fn write_secret(account: &str, secret: &str) -> Result<(), String> {
    keyring::Entry::new(SERVICE_NAME, account)
        .map_err(|e| e.to_string())?
        .set_password(secret)
        .map_err(|e| e.to_string())
}

fn read_secret(account: &str) -> Option<String> {
    keyring::Entry::new(SERVICE_NAME, account)
        .ok()
        .and_then(|entry| entry.get_password().ok())
}

fn summarize_result(result: &ExecutionResult) -> String {
    if result.exit_code == 0 {
        format!("Succeeded in {}ms.", result.duration_ms)
    } else {
        format!("Failed with exit code {} in {}ms.", result.exit_code, result.duration_ms)
    }
}

fn parse_risk(value: &str) -> RiskLevel {
    match value {
        "safe" | "Safe" => RiskLevel::Safe,
        "dangerous" | "Dangerous" => RiskLevel::Dangerous,
        _ => RiskLevel::Caution,
    }
}

fn parse_shell(value: &str) -> ShellKind {
    match value {
        "bash" | "Bash" => ShellKind::Bash,
        _ => ShellKind::PowerShell,
    }
}

fn required_string(value: &Value, field: &str) -> Result<String, String> {
    value[field]
        .as_str()
        .filter(|item| !item.trim().is_empty())
        .map(|item| item.to_string())
        .ok_or_else(|| format!("Model response is missing required field: {field}"))
}

fn now_secs() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_secs()
}

pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_shell::init())
        .manage(AppState {
            config: Mutex::new(load_config()),
        })
        .invoke_handler(tauri::generate_handler![
            classify_command,
            delete_ssh_host,
            execute_plan,
            get_app_config,
            list_ssh_hosts,
            plan_command,
            save_model_config,
            save_security_config,
            save_ssh_host,
            test_model_connection
        ])
        .run(tauri::generate_context!())
        .expect("error while running tauri application");
}
