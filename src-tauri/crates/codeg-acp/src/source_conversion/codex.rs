//! What Codex runs on. Its own files alone decide it, `config.toml` and
//! `auth.json`: v0.60.0 wrote a provider's address and key into them and
//! passed none at a launch.

use std::path::Path;

use serde_json::Value;

use super::ran_on::{same_url, text, Endpoint, Env};
use crate::acp::codex_catalog_commit::{auth_api_key, AUTH_REL, CONFIG_REL};
use crate::agents::resolver::CODEX_BUILT_IN_PROVIDER;

const OPENAI_URL: &str = "https://api.openai.com/v1";

/// What a provider's entry of `config.toml` sends with a request.
enum Credential {
    /// The key in the entry.
    Token(String),
    /// The key in an environment variable.
    Variable(String),
    /// What `auth.json` holds.
    Stored,
    /// A command's answer.
    Command,
    Nothing,
}

/// What `auth.json` gives: with both and no `auth_mode`, Codex takes the key.
enum Stored {
    Key(String),
    Login,
    Nothing,
}

/// The provider `config.toml` names.
struct Route {
    id: String,
    base_url: Option<String>,
    credential: Credential,
}

pub(super) struct Files {
    /// `None`: Codex can't read it, and doesn't start.
    route: Option<Route>,
    model: Option<String>,
    stored: Stored,
    /// The key in `auth.json`, in use or not.
    key: Option<String>,
}

impl Files {
    pub fn read(home: &Path) -> Self {
        let config = match text(&home.join(CONFIG_REL)) {
            Some(raw) => raw.parse::<toml::Table>().ok(),
            None => Some(toml::Table::new()),
        };
        let setting = |name: &str| filled(config.as_ref()?.get(name));
        let in_keyring = setting("cli_auth_credentials_store").as_deref() == Some("keyring");
        let auth = text(&home.join(AUTH_REL)).unwrap_or_default();
        let key = auth_api_key(&auth);
        let auth: Value = serde_json::from_str(&auth).unwrap_or_default();
        let at = |pointer: &str| {
            auth.pointer(pointer)
                .and_then(Value::as_str)
                .map(str::trim)
                .filter(|value| !value.is_empty())
        };
        let login = at("/tokens/access_token").is_some();
        let mode = at("/auth_mode").map(str::to_ascii_lowercase);
        let stored = match (mode.as_deref(), key.clone()) {
            // What is there can't be read without asking the user.
            _ if in_keyring => Stored::Login,
            (Some("apikey") | None, Some(key)) => Stored::Key(key),
            (Some("apikey"), None) => Stored::Nothing,
            _ if login => Stored::Login,
            _ => Stored::Nothing,
        };
        Self {
            route: config.as_ref().map(route),
            model: setting("model"),
            stored,
            key,
        }
    }

    /// Whether Codex sent its requests to `bound` with its key. `var` reads an
    /// environment variable as Codex had it.
    pub fn runs_on(&self, bound: &Endpoint, var: impl Fn(&str) -> Option<String>) -> bool {
        let Some(route) = &self.route else {
            return false;
        };
        let there = route.base_url.as_deref();
        if !there.is_some_and(|url| same_url(url, &bound.base_url)) {
            return false;
        }
        let vendor = route.id == CODEX_BUILT_IN_PROVIDER;
        match &route.credential {
            Credential::Token(key) => *key == bound.key,
            // Without it Codex doesn't start a turn.
            Credential::Variable(name) => var(name).is_none_or(|key| key == bound.key),
            Credential::Nothing => true,
            Credential::Command => false,
            Credential::Stored => match &self.stored {
                Stored::Key(key) => *key == bound.key,
                // A login beside a provider's key went to the provider, which
                // can't use it. One without a key may be there for just that.
                Stored::Login => !vendor && !bound.key.is_empty(),
                Stored::Nothing => !vendor,
            },
        }
    }

    /// What the files say under the names v0.60.0 saved its copies of it.
    pub fn as_variables(&self) -> Env {
        let route = self.route.as_ref();
        let token = route.and_then(|route| match &route.credential {
            Credential::Token(key) => Some(key.clone()),
            _ => None,
        });
        let all = [
            ("OPENAI_BASE_URL", route.and_then(|route| route.base_url.clone())),
            ("OPENAI_API_KEY", token.or_else(|| self.key.clone())),
            ("OPENAI_MODEL", self.model.clone()),
        ];
        all.into_iter()
            .filter_map(|(name, value)| Some((name.to_owned(), value?)))
            .collect()
    }

    /// The environment variable Codex takes the key from.
    pub fn key_variable(&self) -> Option<&str> {
        match &self.route.as_ref()?.credential {
            Credential::Variable(name) => Some(name),
            _ => None,
        }
    }
}

fn filled(value: Option<&toml::Value>) -> Option<String> {
    let value = value?.as_str()?.trim();
    (!value.is_empty()).then(|| value.to_owned())
}

fn route(config: &toml::Table) -> Route {
    let id = filled(config.get("model_provider"))
        .unwrap_or_else(|| CODEX_BUILT_IN_PROVIDER.to_owned());
    if id == CODEX_BUILT_IN_PROVIDER {
        let base_url = filled(config.get("openai_base_url"));
        return Route {
            id,
            base_url: Some(base_url.unwrap_or_else(|| OPENAI_URL.to_owned())),
            credential: Credential::Stored,
        };
    }
    let entry = config
        .get("model_providers")
        .and_then(|providers| providers.get(&id))
        .and_then(toml::Value::as_table);
    let get = |name: &str| entry.and_then(|entry| entry.get(name));
    // The order Codex looks in.
    let credential = if let Some(name) = filled(get("env_key")) {
        Credential::Variable(name)
    } else if let Some(token) = filled(get("experimental_bearer_token")) {
        Credential::Token(token)
    } else if get("auth").is_some() {
        Credential::Command
    } else if get("requires_openai_auth").and_then(toml::Value::as_bool) == Some(true) {
        Credential::Stored
    } else {
        Credential::Nothing
    };
    Route {
        id,
        base_url: filled(get("base_url")),
        credential,
    }
}
