//! Identities through the gateway's API: made, saved as a backup and read back.
use anyhow::{Context, Result};
use serde_json::{Value, json};
use std::{process::Stdio, time::Duration};
use tokio::io::{AsyncBufReadExt, BufReader};

#[tokio::test]
async fn identities_survive_a_backup() -> Result<()> {
    let mut gateway = tokio::process::Command::new(env!("CARGO_BIN_EXE_mumh5-web"))
        .env_clear()
        .env("MUMH5_PORT", "0")
        .env("MUMH5_SERVERS", "127.0.0.1:1")
        .env("MUMH5_STUN_PORT", "0")
        .stdout(Stdio::piped())
        .kill_on_drop(true)
        .spawn()?;
    let mut lines = BufReader::new(gateway.stdout.take().context("stdout")?).lines();
    let line = tokio::time::timeout(Duration::from_secs(10), lines.next_line()).await??;
    let line = line.context("no banner")?;
    let base = line.trim_start_matches("mumh5: ").trim_end_matches('/');
    let client = reqwest::Client::new();
    let ask = async |action: &str, body: Value| -> Result<(u16, Value)> {
        let res = client
            .post(format!("{base}/api/identity/{action}"))
            .header("content-type", "application/json")
            .body(body.to_string())
            .send()
            .await?;
        let status = res.status().as_u16();
        Ok((status, serde_json::from_slice(&res.bytes().await?)?))
    };
    let (status, made) = ask("create", json!({"name":"Test","email":""})).await?;
    assert_eq!((status, &made["commonName"]), (200, &json!("Test")));
    let (status, saved) = ask(
        "export",
        json!({"certPem":made["certPem"],"keyPem":made["keyPem"],"password":"secret","name":"Test"}),
    )
    .await?;
    assert_eq!(status, 200, "{saved}");
    let (status, read) = ask("import", json!({"p12":saved["p12"],"password":"secret"})).await?;
    assert_eq!(
        (status, &read["fingerprint"]),
        (200, &made["fingerprint"]),
        "{read}"
    );
    let (status, refused) = ask("import", json!({"p12":saved["p12"],"password":"no"})).await?;
    assert_eq!(status, 400);
    assert!(
        refused["error"]
            .as_str()
            .unwrap_or("")
            .contains("check the password"),
        "{refused}"
    );
    assert_eq!(ask("other", json!({})).await?.0, 400);
    Ok(())
}
