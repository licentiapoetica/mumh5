//! Work with keys that visitors send. A file can ask for any amount of it (the iterations of a
//! PKCS#12 backup, also inside its encrypted parts, or the size of a key), and OpenSSL cannot be
//! interrupted, so it runs in a process of its own that is ended when it takes too long.
use anyhow::{Context, Result, anyhow, bail, ensure};
use base64::{Engine, engine::general_purpose::STANDARD};
use mumh5_core::identity::Identity;
use mumh5_platform::certificates;
use openssl::{
    asn1::Asn1Time,
    bn::{BigNum, MsbOption},
    hash::MessageDigest,
    pkey::{Id, PKey},
    rsa::Rsa,
    x509::{X509, X509NameBuilder},
};
use serde_json::{Value, json};
use std::{
    collections::HashMap,
    io::Read,
    net::{IpAddr, Ipv6Addr},
    process::Stdio,
    sync::{Arc, Mutex},
    time::Duration,
};
use tokio::{
    io::AsyncWriteExt,
    process::Command,
    sync::{OwnedSemaphorePermit, Semaphore},
};

/// The first argument that makes this program do one job from its input and end
pub const WORKER: &str = "--key-worker";
const TIME: Duration = Duration::from_secs(5);
/// How long a job may wait for its turn
const WAIT: Duration = Duration::from_secs(10);
const AT_ONCE: usize = 4;
const MAX_KEY_PEM: usize = 16 * 1024;
const MAX_CERT_PEM: usize = 64 * 1024;
const MAX_RSA_BITS: i32 = 8192;
const BUSY: &str = "Identity service busy; try again";

pub struct Keys {
    slots: Arc<Semaphore>,
    /// One job at a time for each address, so a single one cannot take all the slots
    clients: Mutex<HashMap<IpAddr, Arc<Semaphore>>>,
}
impl Default for Keys {
    fn default() -> Self {
        Self {
            slots: Arc::new(Semaphore::new(AT_ONCE)),
            clients: Default::default(),
        }
    }
}
/// Who counts as one visitor: an IPv6 connection usually has a whole /64 to itself.
fn visitor(ip: IpAddr) -> IpAddr {
    match ip.to_canonical() {
        IpAddr::V6(a) => Ipv6Addr::from_bits(a.to_bits() & !(u64::MAX as u128)).into(),
        v4 => v4,
    }
}
impl Keys {
    async fn turn(&self, ip: IpAddr, wait: Duration) -> Result<[OwnedSemaphorePermit; 2]> {
        let own = {
            let mut clients = self.clients.lock().map_err(|_| anyhow!(BUSY))?;
            // Whoever runs or waits holds a reference
            clients.retain(|_, s| Arc::strong_count(s) > 1);
            clients
                .entry(visitor(ip))
                .or_insert_with(|| Arc::new(Semaphore::new(1)))
                .clone()
        };
        let slots = self.slots.clone();
        let both = async { anyhow::Ok([own.acquire_owned().await?, slots.acquire_owned().await?]) };
        tokio::time::timeout(wait, both).await.context(BUSY)?
    }
    pub async fn run(&self, ip: IpAddr, action: &str, input: Value) -> Result<Value> {
        let _turn = self.turn(ip, WAIT).await?;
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
        "create" => certificates::fresh(&make(v)?),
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

/// A new self-signed identity: the name, and whatever was filled in under Advanced
/// (`src/core/cert-options.ts` has the same limits).
fn make(v: &Value) -> Result<Identity> {
    const INVALID: &str = "Invalid certificate details";
    let text = |k: &str| v[k].as_str().unwrap_or("").trim();
    let number = |k: &str, default: u32| match &v[k] {
        Value::Null => Ok(default),
        n => n
            .as_u64()
            .and_then(|n| u32::try_from(n).ok())
            .context(INVALID),
    };
    let years = number("years", 10)?;
    let bits = number("keyBits", 2048)?;
    ensure!(
        (1..=50).contains(&years) && [2048, 3072, 4096].contains(&bits),
        INVALID
    );
    let mut subject = X509NameBuilder::new()?;
    subject.append_entry_by_text("CN", text("name"))?;
    for (field, key, max) in [
        ("O", "organization", 64),
        ("OU", "unit", 64),
        ("L", "locality", 128),
        ("ST", "state", 128),
        ("C", "country", 2),
        ("emailAddress", "email", 128),
    ] {
        let value = text(key);
        if !value.is_empty() {
            ensure!(value.chars().count() <= max, INVALID);
            // OpenSSL checks the letters, and that a country has two
            subject
                .append_entry_by_text(field, value)
                .map_err(|_| anyhow!(INVALID))?;
        }
    }
    let subject = subject.build();
    let key = PKey::from_rsa(Rsa::generate(bits)?)?;
    let mut serial = BigNum::new()?;
    serial.rand(128, MsbOption::MAYBE_ZERO, false)?;
    let mut cert = X509::builder()?;
    cert.set_version(2)?;
    cert.set_serial_number(&*serial.to_asn1_integer()?)?;
    cert.set_subject_name(&subject)?;
    cert.set_issuer_name(&subject)?;
    cert.set_pubkey(&key)?;
    cert.set_not_before(&*Asn1Time::days_from_now(0)?)?;
    cert.set_not_after(&*Asn1Time::days_from_now(years * 365 + years / 4)?)?;
    cert.sign(&key, MessageDigest::sha256())?;
    Ok(Identity {
        cert_pem: String::from_utf8(cert.build().to_pem()?)?,
        key_pem: String::from_utf8(key.private_key_to_pem_pkcs8()?)?,
    })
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
    // OpenSSL would ask for the password on the terminal, for a certificate too
    ensure!(
        !identity.key_pem.contains("ENCRYPTED") && !identity.cert_pem.contains("ENCRYPTED"),
        "The identity is encrypted"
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
        let marked = Identity {
            cert_pem: identity
                .cert_pem
                .replacen('\n', "\nProc-Type: 4,ENCRYPTED\n", 1),
            key_pem: identity.key_pem.clone(),
        };
        let error = check(&marked).unwrap_err();
        assert!(error.to_string().contains("encrypted"), "{error}");
    }
    #[test]
    fn advanced_details_are_optional_and_checked() {
        let subject = |v: Value| {
            let made = certificates::fresh(&make(&v).unwrap()).unwrap();
            made["cert"]["subject"].as_str().unwrap().to_owned()
        };
        assert_eq!(subject(json!({"name":"a"})), "CN=a");
        let all = json!({"name":"Jörg","organization":"Kübel","unit":"Ops","locality":"Köln",
            "state":"NRW","country":"DE","email":"a@example.com","years":50,"keyBits":3072});
        assert_eq!(
            subject(all.clone()),
            "CN=Jörg, O=Kübel, OU=Ops, L=Köln, ST=NRW, C=DE, emailAddress=a@example.com"
        );
        let made = certificates::fresh(&make(&all).unwrap()).unwrap();
        assert_eq!(made["cert"]["keyBits"], 3072);
        for bad in [
            json!({"name":"a","country":"DEU"}),
            json!({"name":"a","country":"D"}),
            json!({"name":"a","organization":"x".repeat(65)}),
            json!({"name":"a","years":0}),
            json!({"name":"a","years":51}),
            json!({"name":"a","keyBits":16384}),
        ] {
            let error = make(&bad).err().expect("refused").to_string();
            assert_eq!(error, "Invalid certificate details", "{bad}");
        }
    }
    #[tokio::test]
    async fn jobs_of_one_visitor_take_turns() {
        let keys = Keys::default();
        let at = |ip: &str| ip.parse::<IpAddr>().unwrap();
        let (soon, later) = (Duration::from_millis(20), Duration::from_secs(5));
        let first = keys.turn(at("2001:db8::1"), soon).await.unwrap();
        // The same /64, then others
        let error = keys.turn(at("2001:db8::2"), soon).await.unwrap_err();
        assert_eq!(error.to_string(), BUSY);
        assert!(keys.turn(at("2001:db8:0:1::1"), soon).await.is_ok());
        assert!(keys.turn(at("192.0.2.1"), soon).await.is_ok());
        let (next, ()) = tokio::join!(keys.turn(at("2001:db8::2"), later), async {
            tokio::time::sleep(soon).await;
            drop(first);
        });
        assert!(next.is_ok());
        drop(next);
        let _ = keys.turn(at("192.0.2.1"), soon).await;
        assert_eq!(keys.clients.lock().unwrap().len(), 1, "others forgotten");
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
