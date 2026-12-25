//! Player add-ons for the browser version (docs/addons.md): files the operator puts in a folder.
//! Their pages are served under an address of their own and only there, so a browser keeps them
//! away from the app, its storage and its API. The manifest is the one of src/core/addon.ts.
use anyhow::{Context, Result, bail};
use axum::{
    body::Body,
    extract::Request,
    http::{HeaderMap, HeaderValue, Method, StatusCode, header},
    response::{IntoResponse, Response},
};
use serde_json::{Value, json};
use std::{collections::HashMap, path::Path};
use url::Url;

const SUFFIX: &str = ".mumh5-addon.js";
const LIMIT: u64 = 512 * 1024;
/// As ADDON_PAGE in src/core/addon.ts
const PAGE: &str = "<!doctype html><meta charset=\"utf-8\"><title>mumh5 add-on</title><style>html,body{margin:0;height:100%;overflow:hidden;background:#000}</style><body><script src=\"addon.js\"></script>";
/// Where the page allows the frames of the desktop app's add-ons
const SCHEME: &str = "mumh5-addon:";

struct Addon {
    manifest: Value,
    policy: HeaderValue,
    source: String,
}
pub struct Addons {
    origin: String,
    host: String,
    addons: HashMap<String, Addon>,
    page: String,
}

fn is_id(id: &str) -> bool {
    // `radio` is the player built into the app
    id != "radio"
        && id.len() <= 40
        && id.starts_with(|c: char| c.is_ascii_lowercase())
        && id
            .chars()
            .all(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || c == '-')
}
/// Goes into a header, so nothing but a plain host name may pass.
fn is_host(host: &str) -> bool {
    host.len() <= 253
        && host.contains('.')
        && host.split('.').all(|part| {
            !part.is_empty()
                && !part.starts_with('-')
                && !part.ends_with('-')
                && part
                    .chars()
                    .all(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || c == '-')
        })
}

fn read(source: String) -> Result<(String, Addon)> {
    let head = source
        .trim_start_matches('\u{feff}')
        .trim_start()
        .strip_prefix("/*")
        .and_then(|s| s.trim_start().strip_prefix("mumh5-addon"))
        .and_then(|s| s.split_once("*/"))
        .context("no manifest")?
        .0;
    let manifest: Value = serde_json::from_str(head).context("the manifest is no JSON")?;
    let id = manifest["id"].as_str().unwrap_or("").to_owned();
    if manifest["api"] != 1 || !is_id(&id) {
        bail!("not an add-on of version 1");
    }
    let mut hosts = Vec::new();
    for host in manifest["hosts"].as_array().into_iter().flatten() {
        let host = host
            .as_str()
            .filter(|h| is_host(h))
            .context("a wrong host")?;
        hosts.push(format!("https://{host}"));
    }
    let hosts = hosts.join(" ");
    let only = if hosts.is_empty() { "'none'" } else { &hosts };
    let policy = format!(
        "default-src 'none'; script-src 'self'; style-src 'unsafe-inline'; img-src data: blob: {hosts}; media-src blob: {hosts}; connect-src {only}; frame-src {only}; base-uri 'none'; form-action 'none'"
    );
    let policy = HeaderValue::from_str(&policy)?;
    Ok((
        id,
        Addon {
            manifest,
            policy,
            source,
        },
    ))
}

impl Addons {
    /// None without a folder. A file that is no add-on is left out and named in the log.
    pub fn load(dir: Option<&Path>, address: Option<&str>, assets: &Path) -> Result<Option<Self>> {
        let (Some(dir), Some(address)) = (dir, address) else {
            if dir.is_some() || address.is_some() {
                bail!("MUMH5_ADDONS and MUMH5_ADDONS_URL belong together");
            }
            return Ok(None);
        };
        let url = Url::parse(address).context("MUMH5_ADDONS_URL")?;
        if !matches!(url.scheme(), "http" | "https") || url.path() != "/" || url.query().is_some() {
            bail!("MUMH5_ADDONS_URL is an address without a path, like https://addons.example.com");
        }
        let origin = url.origin().ascii_serialization();
        let host = origin
            .split_once("://")
            .context("MUMH5_ADDONS_URL")?
            .1
            .to_owned();
        let mut addons = HashMap::new();
        for entry in std::fs::read_dir(dir).with_context(|| format!("{}", dir.display()))? {
            let path = entry?.path();
            if !path.to_string_lossy().ends_with(SUFFIX) {
                continue;
            }
            let found = std::fs::metadata(&path)
                .context("unreadable")
                .and_then(|m| {
                    if m.len() > LIMIT {
                        bail!("too large");
                    }
                    read(std::fs::read_to_string(&path)?)
                });
            match found {
                Ok((id, addon)) => {
                    addons.insert(id, addon);
                }
                Err(e) => tracing::warn!(file = %path.display(), "add-on left out: {e:#}"),
            }
        }
        let page = std::fs::read_to_string(assets.join("index.html"))
            .context("index.html")?
            .replace(SCHEME, &origin);
        Ok(Some(Self {
            origin,
            host,
            addons,
            page,
        }))
    }

    /// For /api/config
    pub fn describe(&self) -> Value {
        let mut list: Vec<_> = self.addons.iter().collect();
        list.sort_by_key(|(id, _)| id.as_str());
        json!({"url": self.origin, "list": list.iter().map(|(_, a)| &a.manifest).collect::<Vec<_>>()})
    }

    /// Whether a request came to the add-ons' address
    pub fn asked(&self, headers: &HeaderMap) -> bool {
        headers
            .get(header::HOST)
            .and_then(|h| h.to_str().ok())
            .is_some_and(|h| h.eq_ignore_ascii_case(&self.host))
    }

    pub fn serve(&self, request: &Request) -> Response {
        let mut parts = request.uri().path().trim_start_matches('/').splitn(2, '/');
        let addon = parts.next().and_then(|id| self.addons.get(id));
        let (kind, body) = match (addon, parts.next()) {
            (Some(_), Some("")) => ("text/html; charset=utf-8", PAGE.to_owned()),
            (Some(a), Some("addon.js")) => ("text/javascript; charset=utf-8", a.source.clone()),
            _ => return StatusCode::NOT_FOUND.into_response(),
        };
        if !matches!(*request.method(), Method::GET | Method::HEAD) {
            return StatusCode::METHOD_NOT_ALLOWED.into_response();
        }
        let mut res = ([(header::CONTENT_TYPE, kind)], body).into_response();
        let headers = res.headers_mut();
        headers.insert(header::CACHE_CONTROL, HeaderValue::from_static("no-cache"));
        headers.insert(
            header::X_CONTENT_TYPE_OPTIONS,
            HeaderValue::from_static("nosniff"),
        );
        if let Some(a) = addon {
            headers.insert(header::CONTENT_SECURITY_POLICY, a.policy.clone());
        }
        res
    }

    /// The app's page, which has to allow frames from the add-ons' address. A copy that a browser
    /// kept may be from before that, so it is always sent.
    pub fn app_page(&self, mut res: Response) -> Response {
        for name in [
            header::CONTENT_LENGTH,
            header::CONTENT_ENCODING,
            header::ACCEPT_RANGES,
            header::LAST_MODIFIED,
            header::ETAG,
        ] {
            res.headers_mut().remove(name);
        }
        *res.body_mut() = Body::from(self.page.clone());
        res
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    fn file(manifest: &str) -> String {
        format!("/* mumh5-addon {manifest} */ run()")
    }
    #[test]
    fn manifests() {
        let (id, a) = read(file(r#"{"api":1,"id":"a-1","hosts":["www.example.com"]}"#)).unwrap();
        assert_eq!(id, "a-1");
        let policy = a.policy.to_str().unwrap();
        assert!(policy.contains("frame-src https://www.example.com;"));
        let (_, a) = read(file(r#"{"api":1,"id":"a"}"#)).unwrap();
        assert!(a.policy.to_str().unwrap().contains("connect-src 'none';"));
        for bad in [
            r#"{"api":2,"id":"a"}"#,
            r#"{"api":1,"id":"../a"}"#,
            r#"{"api":1,"id":"a","hosts":["x.example; script-src *"]}"#,
            r#"{"api":1,"id":"a","hosts":["*"]}"#,
            "{",
        ] {
            assert!(read(file(bad)).is_err(), "{bad}");
        }
        assert!(read("run()".into()).is_err());
    }
}
