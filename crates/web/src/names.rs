//! Names in certificates the way the desktop app gives them: one field on each line. The shared
//! `certificates::describe` joins them with commas, which a value can contain too, so whoever
//! made the certificate could show fields that are not in it.
use anyhow::{Context, Result};
use openssl::x509::{X509, X509NameRef};
use serde_json::Value;

fn lines(name: &X509NameRef) -> String {
    let field = |e: &openssl::x509::X509NameEntryRef| {
        let value = e.data().to_string().unwrap_or_default();
        // A line break in a value must not start a field (Node writes `\0A` as well)
        let value: String = value
            .chars()
            .map(|c| match c {
                c if c.is_control() => format!("\\{:02X}", c as u32),
                c => c.to_string(),
            })
            .collect();
        let key = e.object().nid().short_name().unwrap_or("?");
        format!("{key}={value}")
    };
    name.entries().map(field).collect::<Vec<_>>().join("\n")
}
/// Rewrites the names in what `certificates::describe` returned.
pub fn by_line(cert: &mut Value) -> Result<()> {
    let pem = cert["pem"].as_str().context("No certificate")?;
    let x509 = X509::from_pem(pem.as_bytes())?;
    cert["subject"] = lines(x509.subject_name()).into();
    cert["issuer"] = lines(x509.issuer_name()).into();
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use openssl::{
        asn1::Asn1Time, hash::MessageDigest, pkey::PKey, rsa::Rsa, x509::X509NameBuilder,
    };
    #[test]
    fn values_cannot_add_fields() {
        let mut name = X509NameBuilder::new().unwrap();
        name.append_entry_by_text("CN", "alice").unwrap();
        name.append_entry_by_text("O", "Foo, Dept=IT").unwrap();
        name.append_entry_by_text("OU", "x\nCN=root").unwrap();
        let name = name.build();
        let key = PKey::from_rsa(Rsa::generate(2048).unwrap()).unwrap();
        let mut cert = X509::builder().unwrap();
        cert.set_subject_name(&name).unwrap();
        cert.set_issuer_name(&name).unwrap();
        cert.set_pubkey(&key).unwrap();
        let now = Asn1Time::days_from_now(0).unwrap();
        cert.set_not_before(&now).unwrap();
        cert.set_not_after(&now).unwrap();
        cert.sign(&key, MessageDigest::sha256()).unwrap();
        let pem = String::from_utf8(cert.build().to_pem().unwrap()).unwrap();
        let mut cert = serde_json::json!({ "pem": pem });
        by_line(&mut cert).unwrap();
        let expected = "CN=alice\nO=Foo, Dept=IT\nOU=x\\0ACN=root";
        assert_eq!(cert["subject"], expected);
        assert_eq!(cert["issuer"], expected);
    }
}
