use anyhow::{Context, Result, bail};
use clap::{ArgAction, Parser, builder::BoolishValueParser};
use mumh5_platform::turn;
use serde::Serialize;
use std::{
    net::{IpAddr, SocketAddr},
    path::PathBuf,
};
/// Every setting is an environment variable (how the Docker image and docker-compose set them)
/// or the flag of the same name; `mumh5-web --help` lists them with their defaults. Switches take
/// 1, true, yes or on (0, false, no, off); a bare flag means on.
#[derive(Parser, Clone, Debug)]
#[command(
    name = "mumh5-web",
    about = "mumh5 web app and Mumble gateway for browsers"
)]
pub struct Options {
    /// Mumble servers browsers may connect to: host[:port][=Label],... (--server may repeat)
    #[arg(long, alias = "server", env = "MUMH5_SERVERS", action = ArgAction::Append, value_delimiter = ',')]
    pub servers: Vec<String>,
    /// One server added to the saved servers of each browser, also allowed: host[:port][=Label]
    #[arg(long, env = "MUMH5_DEFAULT_SERVER", default_value = "")]
    pub default_server: String,
    /// Allow any public server, not only the listed ones
    #[arg(long, env = "MUMH5_ALLOW_ANY", action = ArgAction::Set, num_args = 0..=1, default_value_t = false, default_missing_value = "true", value_parser = BoolishValueParser::new())]
    pub allow_any: bool,
    /// Also allow private and loopback servers with MUMH5_ALLOW_ANY (not the relay's peers)
    #[arg(long, env = "MUMH5_ALLOW_PRIVATE", action = ArgAction::Set, num_args = 0..=1, default_value_t = false, default_missing_value = "true", value_parser = BoolishValueParser::new())]
    pub allow_private: bool,
    /// Port of the page and the API
    #[arg(long, env = "MUMH5_PORT", default_value_t = 8080)]
    pub port: u16,
    /// Address the page and the API listen on
    #[arg(long, env = "MUMH5_BIND", default_value = "127.0.0.1")]
    pub bind: IpAddr,
    /// The web build to serve (dist-web)
    #[arg(
        long = "static",
        alias = "assets",
        env = "MUMH5_STATIC",
        default_value = "frontend/dist"
    )]
    pub static_dir: PathBuf,
    /// Folder with player add-ons (*.mumh5-addon.js) to offer
    #[arg(long, env = "MUMH5_ADDONS")]
    pub addons: Option<PathBuf>,
    /// Address of the add-ons' pages: another host name that leads to this gateway too
    #[arg(long, env = "MUMH5_ADDONS_URL")]
    pub addons_url: Option<String>,
    /// Allowed Origin headers, comma separated; empty means the page's own host, * allows all
    #[arg(long, env = "MUMH5_ORIGINS", default_value = "")]
    pub origins: String,
    /// Take the client address from X-Forwarded-For (behind a reverse proxy)
    #[arg(long, env = "MUMH5_TRUST_PROXY", action = ArgAction::Set, num_args = 0..=1, default_value_t = false, default_missing_value = "true", value_parser = BoolishValueParser::new())]
    pub trust_proxy: bool,
    /// Start each Mumble connection with a PROXY protocol line naming the browser's address
    #[arg(long, env = "MUMH5_SEND_PROXY", action = ArgAction::Set, num_args = 0..=1, default_value_t = false, default_missing_value = "true", value_parser = BoolishValueParser::new())]
    pub send_proxy: bool,
    /// UDP and TCP port of STUN and the relay for screen sharing; 0 turns both off
    #[arg(long, env = "MUMH5_STUN_PORT", default_value_t = 3478)]
    pub stun_port: u16,
    /// Address STUN and the relay listen on (:: is IPv4 and IPv6)
    #[arg(long, env = "MUMH5_STUN_BIND", default_value = "::")]
    pub stun_bind: IpAddr,
    /// Relay streams for browsers that cannot connect directly (off: STUN only; mumpeer: STUN and
    /// the streams of mumpeer links, no open relay)
    #[arg(long, env = "MUMH5_TURN", action = ArgAction::Set, num_args = 0..=1, default_value = "on", default_missing_value = "on", value_parser = relay_mode)]
    pub turn: RelayMode,
    /// Public address announced for relayed streams (behind a 1:1 NAT); found when unset
    #[arg(long, env = "MUMH5_TURN_IP")]
    pub turn_ip: Option<IpAddr>,
    /// UDP ports the relay uses for streams: MIN-MAX
    #[arg(long, env = "MUMH5_TURN_PORTS", default_value = "49160-49659", value_parser = port_range)]
    pub turn_ports: (u16, u16),
    /// Relay routes in total
    #[arg(long, env = "MUMH5_TURN_MAX", default_value_t = 500, value_parser = positive)]
    pub turn_max: usize,
    /// Relay routes per client address
    #[arg(long, env = "MUMH5_TURN_PER_ADDRESS", default_value_t = 64, value_parser = positive)]
    pub turn_per_address: usize,
    /// Relay addresses handed to clients instead of this host's port, comma separated
    #[arg(long, env = "MUMH5_TURN_URLS", default_value = "")]
    pub turn_urls: String,
    /// TLS ports the gateway dials for a mumpeer relay, comma separated
    #[arg(long, env = "MUMH5_MUMPEER_PORTS", default_value = "443")]
    pub mumpeer_ports: String,
    /// Browser connections in total
    #[arg(long, env = "MUMH5_MAX_CONNECTIONS", default_value_t = 200, value_parser = positive)]
    pub max_connections: usize,
    /// Browser connections per client address
    #[arg(long, env = "MUMH5_MAX_PER_ADDRESS", default_value_t = 8, value_parser = positive)]
    pub max_per_address: usize,
    /// Largest sound file of a sound pack, in MiB
    #[arg(long, env = "MUMH5_MAX_AUDIO_FILE_MB", default_value_t = 4, value_parser = positive)]
    pub max_audio_file_mb: usize,
    /// Largest sound pack, in MiB
    #[arg(long, env = "MUMH5_MAX_AUDIO_PACK_MB", default_value_t = 32, value_parser = positive)]
    pub max_audio_pack_mb: usize,
    /// Largest unpacked sound pack, in MiB
    #[arg(long, env = "MUMH5_MAX_AUDIO_UNPACKED_MB", default_value_t = 64, value_parser = positive)]
    pub max_audio_unpacked_mb: usize,
    /// Threads serving connections (Linux; each takes its share of them)
    #[arg(long, env = "MUMH5_THREADS", default_value_t = 1, value_parser = positive)]
    pub threads: usize,
    /// Log relay and connection events; RUST_LOG overrides what is logged
    #[arg(long, env = "MUMH5_DEBUG", action = ArgAction::Set, num_args = 0..=1, default_value_t = false, default_missing_value = "true", value_parser = BoolishValueParser::new())]
    pub debug: bool,
}
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum RelayMode {
    Off,
    /// Only for the mumpeer links this gateway keeps
    Mumpeer,
    On,
}
fn relay_mode(s: &str) -> std::result::Result<RelayMode, String> {
    // The words the other switches take, and mumpeer
    match s.trim().to_ascii_lowercase().as_str() {
        "1" | "true" | "t" | "yes" | "y" | "on" => Ok(RelayMode::On),
        "0" | "false" | "f" | "no" | "n" | "off" => Ok(RelayMode::Off),
        "mumpeer" => Ok(RelayMode::Mumpeer),
        _ => Err("must be on, off or mumpeer".into()),
    }
}
fn positive(s: &str) -> std::result::Result<usize, String> {
    match s.trim().parse::<usize>() {
        Ok(n) if n > 0 => Ok(n),
        _ => Err("must be a positive whole number".into()),
    }
}
fn port_range(s: &str) -> std::result::Result<(u16, u16), String> {
    let (min, max) = s.split_once('-').ok_or("use MIN-MAX")?;
    let parse = |p: &str| p.trim().parse::<u16>().map_err(|e| e.to_string());
    Ok((parse(min)?, parse(max)?))
}
fn list(raw: &str) -> Vec<String> {
    raw.split(',')
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_owned)
        .collect()
}
#[derive(Clone, Serialize)]
pub struct Server {
    pub host: String,
    pub port: u16,
    pub label: String,
}
pub fn servers(raw: &str) -> Result<Vec<Server>> {
    raw.split(',')
        .filter(|s| !s.trim().is_empty())
        .map(|s| {
            let (addr, label) = s.trim().split_once('=').unwrap_or((s.trim(), ""));
            let (host, port) = if addr.starts_with('[') {
                let end = addr.find(']').context("Unclosed IPv6 server")?;
                let port = addr[end + 1..].strip_prefix(':').unwrap_or("64738");
                (&addr[1..end], port)
            } else {
                addr.split_once(':').unwrap_or((addr, "64738"))
            };
            let host = host.trim().to_lowercase();
            let port = port.parse::<u16>()?;
            if host.is_empty() || host.len() > 253 || port == 0 {
                bail!("Invalid Mumble target");
            }
            Ok(Server {
                label: if label.trim().is_empty() {
                    host.clone()
                } else {
                    label.trim().into()
                },
                host,
                port,
            })
        })
        .collect()
}
#[derive(Clone)]
pub struct Config {
    pub bind: SocketAddr,
    pub servers: Vec<Server>,
    pub default: Option<Server>,
    pub allow_any: bool,
    pub allow_private: bool,
    pub origins: Vec<String>,
    pub trust_proxy: bool,
    pub send_proxy: bool,
    pub assets: PathBuf,
    pub addons: Option<PathBuf>,
    pub addons_url: Option<String>,
    pub turn: Option<turn::Options>,
    pub turn_urls: Vec<String>,
    pub max_connections: usize,
    pub max_per_address: usize,
    pub audio_limits: serde_json::Value,
    /// TLS ports the gateway dials for a mumpeer relay. Browsers name the port, so without this
    /// list a listed private server would make the gateway a port scanner of its own host.
    pub mumpeer_ports: Vec<u16>,
    pub threads: usize,
    pub debug: bool,
}
/// docker-compose passes the settings it has no value for as empty variables, which mean the
/// default; clap would read them as empty values. Changes the environment, so it must run before
/// any other thread starts.
pub fn forget_empty_settings() {
    for (key, value) in std::env::vars_os() {
        if value.is_empty() && key.to_str().is_some_and(|k| k.starts_with("MUMH5_")) {
            // SAFETY: called first thing in main, while the process has a single thread.
            unsafe { std::env::remove_var(key) };
        }
    }
}
impl Config {
    pub fn from_options(o: Options) -> Result<Self> {
        let mut servers = servers(&o.servers.join(","))?;
        let default = servers::parse_default(&o.default_server, &mut servers)?;
        if servers.is_empty() && !o.allow_any {
            bail!("Set MUMH5_SERVERS, MUMH5_DEFAULT_SERVER or MUMH5_ALLOW_ANY");
        }
        let mib = |n: usize, what: &str| {
            n.checked_mul(1048576)
                .with_context(|| format!("{what} limit overflow"))
        };
        // Entries that are no port are skipped, as before
        let mumpeer_ports: Vec<u16> = o
            .mumpeer_ports
            .split(',')
            .filter_map(|p| p.trim().parse::<u16>().ok())
            .filter(|p| *p > 0)
            .collect();
        if o.turn == RelayMode::Mumpeer && (o.stun_port == 0 || mumpeer_ports.is_empty()) {
            bail!("MUMH5_TURN=mumpeer needs a port in MUMH5_STUN_PORT and in MUMH5_MUMPEER_PORTS");
        }
        let turn = (o.stun_port != 0).then(|| turn::Options {
            bind: SocketAddr::new(o.stun_bind, o.stun_port),
            relay: o.turn != RelayMode::Off,
            lanes_only: o.turn == RelayMode::Mumpeer,
            public_ip: o.turn_ip,
            min_port: o.turn_ports.0,
            max_port: o.turn_ports.1,
            max_allocations: o.turn_max,
            max_per_address: o.turn_per_address,
            allow_private: false,
        });
        Ok(Self {
            bind: SocketAddr::new(o.bind, o.port),
            servers,
            default,
            allow_any: o.allow_any,
            allow_private: o.allow_private,
            origins: list(&o.origins),
            trust_proxy: o.trust_proxy,
            send_proxy: o.send_proxy,
            assets: o.static_dir,
            addons: o.addons,
            addons_url: o.addons_url,
            turn,
            turn_urls: list(&o.turn_urls),
            max_connections: o.max_connections,
            max_per_address: o.max_per_address,
            audio_limits: serde_json::json!({
                "file": mib(o.max_audio_file_mb, "Audio file")?,
                "pack": mib(o.max_audio_pack_mb, "Audio pack")?,
                "unpacked": mib(o.max_audio_unpacked_mb, "Audio unpacked")?,
            }),
            mumpeer_ports,
            threads: o.threads,
            debug: o.debug,
        })
    }
    /// The relay serves anyone with credentials, not only mumpeer links.
    pub fn open_relay(&self) -> bool {
        self.turn.as_ref().is_some_and(|t| t.relay && !t.lanes_only)
    }
    pub fn listed(&self, host: &str, port: u16) -> bool {
        self.servers
            .iter()
            .any(|s| s.host.eq_ignore_ascii_case(host) && s.port == port)
    }
    pub async fn address(&self, host: &str, port: u16) -> Result<SocketAddr> {
        if port == 0 || (!self.allow_any && !self.listed(host, port)) {
            bail!("Server is not permitted by this gateway");
        }
        let addresses: Vec<_> = tokio::time::timeout(
            std::time::Duration::from_secs(10),
            tokio::net::lookup_host((host, port)),
        )
        .await??
        .collect();
        if addresses.is_empty() {
            bail!("Server has no addresses");
        }
        if !self.allow_private
            && !self.listed(host, port)
            && addresses.iter().any(|a| turn::private(a.ip()))
        {
            bail!("Private server address is not permitted");
        }
        Ok(addresses[0])
    }
}
mod servers {
    use super::*;
    pub fn parse_default(raw: &str, list: &mut Vec<Server>) -> Result<Option<Server>> {
        let mut d = super::servers(raw)?;
        if d.len() > 1 {
            bail!("MUMH5_DEFAULT_SERVER takes one server");
        }
        let Some(mut d) = d.pop() else {
            return Ok(None);
        };
        if let Some(s) = list
            .iter_mut()
            .find(|s| s.host == d.host && s.port == d.port)
        {
            if d.label == d.host {
                d.label = s.label.clone();
            } else {
                *s = d.clone();
            }
        } else {
            list.push(d.clone());
        }
        Ok(Some(d))
    }
}
#[cfg(test)]
mod tests {
    use super::*;
    // Flags and variables share one definition, so flags stand in for the environment here.
    fn parse(args: &[&str]) -> Result<Config> {
        let options = Options::try_parse_from(["mumh5-web"].iter().chain(args))?;
        Config::from_options(options)
    }
    #[test]
    fn preserves_operator_config() {
        let c = parse(&[
            "--servers",
            "voice.example=Main,[::1]:64739=Local",
            "--default-server",
            "voice.example",
        ])
        .unwrap();
        assert_eq!(c.servers.len(), 2);
        assert_eq!(c.default.unwrap().label, "Main");
        assert!(!c.allow_private);
        assert!(c.turn.as_ref().unwrap().relay);
        assert_eq!(
            c.turn.as_ref().unwrap().bind,
            "[::]:3478".parse::<SocketAddr>().unwrap()
        );
        assert_eq!(c.bind, "127.0.0.1:8080".parse::<SocketAddr>().unwrap());
        assert_eq!(c.audio_limits["pack"], 32 * 1048576);
        assert_eq!(c.mumpeer_ports, [443]);
        assert_eq!(c.threads, 1);
        let s = ["--servers", "voice.example"];
        assert!(parse(&[&s[..], &["--max-audio-file-mb", "0"]].concat()).is_err());
        let ports = parse(&[&s[..], &["--mumpeer-ports", "8443, x,0,443"]].concat());
        assert_eq!(ports.unwrap().mumpeer_ports, [8443, 443]);
    }
    #[test]
    fn switches_and_ranges() {
        let s = ["--servers", "voice.example"];
        assert!(parse(&[]).is_err(), "no server allowed");
        assert!(parse(&["--allow-any"]).unwrap().allow_any);
        let c = parse(&[&s[..], &["--turn", "off", "--trust-proxy", "yes"]].concat()).unwrap();
        assert!(!c.turn.unwrap().relay);
        assert!(c.trust_proxy);
        let mumpeer = [&s[..], &["--turn", "mumpeer"]].concat();
        let c = parse(&mumpeer).unwrap();
        assert!(!c.open_relay());
        assert!(c.turn.is_some_and(|t| t.relay && t.lanes_only));
        assert!(parse(&[&mumpeer[..], &["--stun-port", "0"]].concat()).is_err());
        assert!(parse(&[&mumpeer[..], &["--mumpeer-ports", "x"]].concat()).is_err());
        assert!(parse(&[&s[..], &["--turn", "maybe"]].concat()).is_err());
        assert!(parse(&[&s[..], &["--turn"]].concat()).unwrap().open_relay());
        assert!(parse(&[&s[..], &["--allow-any", "maybe"]].concat()).is_err());
        assert!(
            parse(&[&s[..], &["--stun-port", "0"]].concat())
                .unwrap()
                .turn
                .is_none()
        );
        let t = parse(&[&s[..], &["--turn-ports", "50000-50010"]].concat()).unwrap();
        assert_eq!(
            t.turn.map(|t| (t.min_port, t.max_port)),
            Some((50000, 50010))
        );
        assert!(parse(&[&s[..], &["--turn-ports", "50000"]].concat()).is_err());
        assert!(parse(&[&s[..], &["--bind", "localhost"]].concat()).is_err());
        // The older flag form, as the Rust branch's docs use it
        let old = parse(&[
            "--server",
            "a.example",
            "--server",
            "b.example:1=B",
            "--assets",
            "x",
        ]);
        let old = old.unwrap();
        assert_eq!(old.servers.len(), 2);
        assert_eq!(old.servers[1].label, "B");
        assert_eq!(old.assets, PathBuf::from("x"));
    }
}
