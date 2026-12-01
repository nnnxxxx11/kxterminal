//! AI provider for the trade journal: OpenAI (default), Anthropic, or any OpenAI-compatible
//! server such as a local Ollama. The user picks the provider and model in settings.
//!
//! Non-secret config lives in `<app data>/ai.json`. API keys live in `<app data>/ai_keys.json`
//! (owner-only permissions) and never go back to the UI; `OPENAI_API_KEY` / `ANTHROPIC_API_KEY`
//! from `.env` work as a fallback.

use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::time::Duration;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Provider {
    Openai,
    Anthropic,
    /// OpenAI-compatible server (Ollama, LM Studio, …) at `base_url`; usually no key.
    Ollama,
}

impl Provider {
    pub fn default_model(self) -> &'static str {
        match self {
            Provider::Openai => "gpt-5-mini",
            Provider::Anthropic => "claude-sonnet-5-5",
            Provider::Ollama => "llama3.1",
        }
    }

    fn default_base(self) -> &'static str {
        match self {
            Provider::Openai => "https://api.openai.com/v1",
            Provider::Anthropic => "https://api.anthropic.com/v1",
            Provider::Ollama => "http://localhost:11434/v1",
        }
    }

    fn env_key(self) -> Option<&'static str> {
        match self {
            Provider::Openai => Some("OPENAI_API_KEY"),
            Provider::Anthropic => Some("ANTHROPIC_API_KEY"),
            Provider::Ollama => None,
        }
    }

    pub fn name(self) -> &'static str {
        match self {
            Provider::Openai => "OpenAI",
            Provider::Anthropic => "Anthropic",
            Provider::Ollama => "Local model",
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct AiConfig {
    pub provider: Provider,
    /// Model per provider, so switching back keeps the earlier choice.
    pub models: HashMap<Provider, String>,
    /// Base URL for the OpenAI-compatible local server.
    pub local_url: String,
    /// The trader's own rules; every review checks the trade against them.
    pub rules: String,
}

impl Default for AiConfig {
    fn default() -> Self {
        Self {
            provider: Provider::Openai,
            models: HashMap::new(),
            local_url: Provider::Ollama.default_base().into(),
            rules: String::new(),
        }
    }
}

impl AiConfig {
    pub fn model(&self) -> String {
        self.models
            .get(&self.provider)
            .filter(|m| !m.trim().is_empty())
            .cloned()
            .unwrap_or_else(|| self.provider.default_model().into())
    }

    fn base(&self) -> String {
        match self.provider {
            Provider::Ollama if !self.local_url.trim().is_empty() => {
                self.local_url.trim().trim_end_matches('/').to_string()
            }
            p => p.default_base().into(),
        }
    }
}

/// What the settings screen sees: config plus which providers have a key (never the key).
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AiConfigView {
    #[serde(flatten)]
    pub config: AiConfig,
    pub model: String,
    pub has_key: HashMap<Provider, bool>,
}

pub struct Ai {
    dir: PathBuf,
    http: reqwest::Client,
}

impl Ai {
    pub fn new(dir: PathBuf, http: reqwest::Client) -> Self {
        Self { dir, http }
    }

    fn config_path(&self) -> PathBuf {
        self.dir.join("ai.json")
    }

    fn keys_path(&self) -> PathBuf {
        self.dir.join("ai_keys.json")
    }

    pub fn config(&self) -> AiConfig {
        std::fs::read_to_string(self.config_path())
            .ok()
            .and_then(|s| serde_json::from_str(&s).ok())
            .unwrap_or_default()
    }

    pub fn save_config(&self, config: &AiConfig) -> Result<(), String> {
        write_file(
            &self.config_path(),
            &serde_json::to_string_pretty(config).map_err(|e| e.to_string())?,
            false,
        )
    }

    fn keys(&self) -> HashMap<Provider, String> {
        std::fs::read_to_string(self.keys_path())
            .ok()
            .and_then(|s| serde_json::from_str(&s).ok())
            .unwrap_or_default()
    }

    fn key(&self, provider: Provider) -> Option<String> {
        self.keys()
            .get(&provider)
            .cloned()
            .or_else(|| std::env::var(provider.env_key()?).ok())
            .map(|k| k.trim().to_string())
            .filter(|k| !k.is_empty())
    }

    /// Save (or with `None`, remove) the API key for a provider.
    pub fn set_key(&self, provider: Provider, key: Option<String>) -> Result<(), String> {
        let mut keys = self.keys();
        match key.map(|k| k.trim().to_string()).filter(|k| !k.is_empty()) {
            Some(k) => keys.insert(provider, k),
            None => keys.remove(&provider),
        };
        write_file(
            &self.keys_path(),
            &serde_json::to_string(&keys).map_err(|e| e.to_string())?,
            true,
        )
    }

    pub fn view(&self) -> AiConfigView {
        let config = self.config();
        let has_key = [Provider::Openai, Provider::Anthropic, Provider::Ollama]
            .into_iter()
            .map(|p| (p, self.key(p).is_some()))
            .collect();
        AiConfigView {
            model: config.model(),
            config,
            has_key,
        }
    }

    /// One request/response with the configured provider. Returns the reply text.
    pub async fn complete(&self, system: &str, user: &str, max_tokens: u32) -> Result<String, String> {
        let config = self.config();
        let provider = config.provider;
        let key = self.key(provider);
        if key.is_none() && provider != Provider::Ollama {
            return Err(format!(
                "No {} API key yet: add it in Journal → Settings",
                provider.name()
            ));
        }
        let model = config.model();
        let base = config.base();
        let request = match provider {
            Provider::Anthropic => self
                .http
                .post(format!("{base}/messages"))
                .header("x-api-key", key.unwrap_or_default())
                .header("anthropic-version", "2023-06-01")
                .json(&json!({
                    "model": model,
                    "max_tokens": max_tokens,
                    "system": system,
                    "messages": [{ "role": "user", "content": user }],
                })),
            Provider::Openai | Provider::Ollama => {
                let mut r = self.http.post(format!("{base}/chat/completions")).json(&json!({
                    "model": model,
                    "max_completion_tokens": max_tokens,
                    "messages": [
                        { "role": "system", "content": system },
                        { "role": "user", "content": user },
                    ],
                }));
                if let Some(k) = key {
                    r = r.bearer_auth(k);
                }
                r
            }
        };
        let resp = request
            .timeout(Duration::from_secs(180))
            .send()
            .await
            .map_err(|e| format!("{} is not reachable: {e}", provider.name()))?;
        let status = resp.status();
        let body: Value = resp
            .json()
            .await
            .map_err(|e| format!("{} sent an unreadable reply: {e}", provider.name()))?;
        if !status.is_success() {
            let msg = body["error"]["message"]
                .as_str()
                .or_else(|| body["error"].as_str())
                .unwrap_or("request failed");
            return Err(format!("{} ({status}): {msg}", provider.name()));
        }
        let text = match provider {
            Provider::Anthropic => body["content"]
                .as_array()
                .into_iter()
                .flatten()
                .filter_map(|b| b["text"].as_str())
                .collect::<Vec<_>>()
                .join(""),
            _ => body["choices"][0]["message"]["content"]
                .as_str()
                .unwrap_or_default()
                .to_string(),
        };
        if text.trim().is_empty() {
            return Err(format!(
                "{} returned an empty answer (model {model}); try a larger model or ask again",
                provider.name()
            ));
        }
        Ok(text.trim().to_string())
    }

    /// Model ids the provider offers, for the settings dropdown.
    pub async fn models(&self) -> Result<Vec<String>, String> {
        let config = self.config();
        let provider = config.provider;
        let mut r = self.http.get(format!("{}/models", config.base()));
        match (provider, self.key(provider)) {
            (Provider::Anthropic, Some(k)) => {
                r = r.header("x-api-key", k).header("anthropic-version", "2023-06-01")
            }
            (_, Some(k)) => r = r.bearer_auth(k),
            (Provider::Ollama, None) => {}
            (p, None) => return Err(format!("No {} API key yet", p.name())),
        }
        let body: Value = r
            .timeout(Duration::from_secs(20))
            .send()
            .await
            .map_err(|e| format!("{} is not reachable: {e}", provider.name()))?
            .json()
            .await
            .map_err(|e| e.to_string())?;
        if let Some(msg) = body["error"]["message"].as_str() {
            return Err(msg.to_string());
        }
        let mut ids: Vec<String> = body["data"]
            .as_array()
            .into_iter()
            .flatten()
            .filter_map(|m| m["id"].as_str().map(String::from))
            // OpenAI lists embedding/audio/image models too; keep chat models.
            .filter(|id| {
                provider != Provider::Openai
                    || (id.starts_with("gpt-") || id.starts_with('o'))
                        && !["audio", "realtime", "tts", "transcribe", "image", "search", "embedding", "moderation"]
                            .iter()
                            .any(|x| id.contains(x))
            })
            .collect();
        ids.sort();
        ids.reverse();
        Ok(ids)
    }
}

fn write_file(path: &Path, text: &str, private: bool) -> Result<(), String> {
    if let Some(dir) = path.parent() {
        std::fs::create_dir_all(dir).map_err(|e| format!("cannot create {}: {e}", dir.display()))?;
    }
    let tmp = path.with_extension("tmp");
    std::fs::write(&tmp, text).map_err(|e| format!("cannot write {}: {e}", tmp.display()))?;
    #[cfg(unix)]
    if private {
        use std::os::unix::fs::PermissionsExt;
        std::fs::set_permissions(&tmp, std::fs::Permissions::from_mode(0o600))
            .map_err(|e| e.to_string())?;
    }
    #[cfg(not(unix))]
    let _ = private;
    std::fs::rename(&tmp, path).map_err(|e| format!("cannot save {}: {e}", path.display()))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn keys_stay_private_and_out_of_the_view() {
        let dir = std::env::temp_dir().join(format!("kx-ai-test-{}", std::process::id()));
        let ai = Ai::new(dir.clone(), reqwest::Client::new());
        ai.set_key(Provider::Anthropic, Some("  sk-test  ".into())).unwrap();
        assert_eq!(ai.key(Provider::Anthropic).as_deref(), Some("sk-test"));
        let view = serde_json::to_string(&ai.view()).unwrap();
        assert!(!view.contains("sk-test"));
        assert!(view.contains("\"anthropic\":true"));
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            let mode = std::fs::metadata(dir.join("ai_keys.json")).unwrap().permissions().mode();
            assert_eq!(mode & 0o777, 0o600);
        }
        ai.set_key(Provider::Anthropic, None).unwrap();
        assert!(ai.keys().is_empty());
        let _ = std::fs::remove_dir_all(dir);
    }

    #[test]
    fn model_defaults_per_provider() {
        let mut c = AiConfig::default();
        assert_eq!(c.model(), "gpt-5-mini");
        c.provider = Provider::Anthropic;
        assert_eq!(c.model(), "claude-sonnet-5-5");
        c.models.insert(Provider::Anthropic, "claude-opus-5-5".into());
        assert_eq!(c.model(), "claude-opus-5-5");
    }
}
