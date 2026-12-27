//! Work with keys that visitors send. A file can ask for any amount of it (the iterations of a
//! PKCS#12 backup, also inside its encrypted parts, or the size of a key), and OpenSSL cannot be
//! interrupted, so it runs in a process of its own that is ended when it takes too long.
use anyhow::{Context, Result, anyhow, bail, ensure};
use base64::{Engine, engine::general_purpose::STANDARD};
use mumh5_core::identity::Identity;
use mumh5_platform::certificates;
use openssl::pkey::{Id, PKey};
use serde_json::{Value, json};
use std::{
    collections::HashSet,
    io::Read,
    net::IpAddr,
    process::Stdio,
    sync::{Arc, Mutex},
    time::Duration,
};
use tokio::{io::AsyncWriteExt, process::Command, sync::Semaphore};

/// The first argument that makes this program do one job from its input and end
pub const WORKER: &str = "--key-worker";
const TIME: Duration = Duration::from_secs(5);
const AT_ONCE: usize = 4;
const MAX_KEY_PEM: usize = 16 * 1024;
const MAX_CERT_PEM: usize = 64 * 1024;
const MAX_RSA_BITS: i32 = 8192;
const BUSY: &str = "Identity service busy; try again";

pub struct Keys {
    slots: Semaphore,
    /// Addresses with a job running: one each, so nobody takes all the slots
    clients: Arc<Mutex<HashSet<IpAddr>>>,
}
impl Default for Keys {
    fn default() -> Self {
        Self {
            slots: Semaphore::new(AT_ONCE),
            clients: Default::default(),
        }
    }
}
struct Turn(Arc<Mutex<HashSet<IpAddr>>>, IpAddr);
impl Drop for Turn {
    fn drop(&mut self) {
        if let Ok(mut clients) = self.0.lock() {
            clients.remove(&self.1);
        }
    }
}
impl Keys {
    fn turn(&self, ip: IpAddr) -> Option<Turn> {
        let new = self.clients.lock().ok()?.insert(ip);
        new.then(|| Turn(self.clients.clone(), ip))
    }
    pub async fn run(&self, ip: IpAddr, action: &str, input: Value) -> Result<Value> {
        let _turn = self.turn(ip).context(BUSY)?;
        let _slot = self.slots.try_acquire().context(BUSY)?;
        // Still this program after an update replaced its file
        let program = if cfg!(target_os = "linux") {
            "/proc/self/exe".into()
        } else {
            std::env::current_exe()?
        };
        let mut command = Command::new(program);
        command.arg(WORKER);
        let job = json!({"action":action,"input":input}).to_string();
        let answer: Value = serde_json::from_slice(&finish(command, job.as_bytes(), TIME).await?)?;
        match answer["error"].as_str() {
            Some(e) => Err(anyhow!("{e}")),
            None => Ok(answer["ok"].clone()),
        }
    }
}
/// What a program answers to `input`, unless it takes too long; then it is ended.
async fn finish(mut command: Command, input: &[u8], time: Duration) -> Result<Vec<u8>> {
    let mut child = command
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .kill_on_drop(true)
        .spawn()?;
    let mut stdin = child.stdin.take().context("stdin")?;
    let work = async {
        stdin.write_all(input).await?;
        drop(stdin);
        anyhow::Ok(child.wait_with_output().await?.stdout)
    };
    tokio::time::timeout(time, work)
        .await
        .map_err(|_| anyhow!("The identity takes too long to process"))?
}

/// The other side of `run`: one job from standard input, its answer to standard output.
pub fn worker() -> Result<()> {
    let mut job = String::new();
    std::io::stdin().read_to_string(&mut job)?;
    let job: Value = serde_json::from_str(&job)?;
    let answer = match work(job["action"].as_str().unwrap_or(""), &job["input"]) {
        Ok(v) => json!({"ok":v}),
        Err(e) => json!({"error":e.to_string()}),
    };
    println!("{answer}");
    Ok(())
}
fn work(action: &str, v: &Value) -> Result<Value> {
    let text = |k: &str| v[k].as_str().unwrap_or("");
    match action {
        "create" => certificates::fresh(&certificates::create(text("name"), text("email"))?),
        "import" => {
            let p12 = STANDARD.decode(text("p12"))?;
            let identity = certificates::import(&p12, text("password"))?;
            check(&identity)?;
            certificates::fresh(&identity)
        }
        "export" => {
            let identity = Identity {
                cert_pem: text("certPem").into(),
                key_pem: text("keyPem").into(),
            };
            check(&identity)?;
            let p12 = certificates::export(&identity, text("password"), text("name"))?;
            Ok(json!({"p12":STANDARD.encode(p12)}))
        }
        _ => bail!("Unknown identity operation"),
    }
}

/// Whether an identity is one to sign with here. A handshake runs on the thread that serves
/// everyone, so a key must not be able to hold it up.
pub fn check(identity: &Identity) -> Result<()> {
    check_key(identity, MAX_RSA_BITS)
}
fn check_key(identity: &Identity, max_bits: i32) -> Result<()> {
    ensure!(
        identity.key_pem.len() <= MAX_KEY_PEM && identity.cert_pem.len() <= MAX_CERT_PEM,
        "The identity is too large"
    );
    // OpenSSL would ask for its password on the terminal
    ensure!(
        !identity.key_pem.contains("ENCRYPTED"),
        "The private key is encrypted"
    );
    let key = PKey::private_key_from_pem(identity.key_pem.as_bytes())?;
    match key.id() {
        Id::RSA => {
            let rsa = key.rsa()?;
            let parts = [
                Some(rsa.n()),
                Some(rsa.e()),
                Some(rsa.d()),
                rsa.p(),
                rsa.q(),
                rsa.dmp1(),
                rsa.dmq1(),
            ];
            ensure!(
                parts.iter().flatten().all(|n| n.num_bits() <= max_bits),
                "The private key is too large"
            );
        }
        Id::EC => ensure!(
            key.ec_key()?.group().curve_name().is_some(),
            "Unsupported private key"
        ),
        Id::ED25519 | Id::ED448 => {}
        _ => bail!("Unsupported private key"),
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn keys_have_a_size_limit() {
        let identity = certificates::create("a", "").unwrap();
        check(&identity).unwrap();
        assert!(check_key(&identity, 1024).is_err());
        let with = |key_pem: String| Identity {
            cert_pem: identity.cert_pem.clone(),
            key_pem,
        };
        assert!(check(&with("x".repeat(MAX_KEY_PEM + 1))).is_err());
        let key = PKey::private_key_from_pem(identity.key_pem.as_bytes()).unwrap();
        let cipher = openssl::symm::Cipher::aes_128_cbc();
        let locked = key
            .private_key_to_pem_pkcs8_passphrase(cipher, b"x")
            .unwrap();
        let error = check(&with(String::from_utf8(locked).unwrap())).unwrap_err();
        assert!(error.to_string().contains("encrypted"), "{error}");
    }
    #[test]
    fn one_job_per_address() {
        let keys = Keys::default();
        let (a, b) = ([192, 0, 2, 1].into(), [192, 0, 2, 2].into());
        let turn = keys.turn(a);
        assert!(turn.is_some() && keys.turn(a).is_none() && keys.turn(b).is_some());
        drop(turn);
        assert!(keys.turn(a).is_some());
    }
    #[cfg(unix)]
    #[tokio::test]
    async fn slow_work_is_ended() {
        let mut slow = Command::new("sleep");
        slow.arg("30");
        let started = std::time::Instant::now();
        let error = finish(slow, b"", Duration::from_millis(100)).await;
        assert!(error.unwrap_err().to_string().contains("too long"));
        assert!(started.elapsed() < Duration::from_secs(5));
        assert_eq!(
            finish(Command::new("cat"), b"same", TIME).await.unwrap(),
            b"same"
        );
    }
}
