use jr_client::{Client, Kind, json, number};
use std::time::Duration;

#[test]
fn only_explicit_loopback() {
    for address in [
        "http://example.org:80",
        "127.0.0.1:0",
        "127.0.0.1:80/x",
        "http://someone@127.0.0.1:9000",
        "localhost:80?token=private",
    ] {
        assert!(matches!(
            Client::new(address, "probe-1", None, Duration::from_secs(1)),
            Err(Kind::Input)
        ));
    }
}

#[test]
fn no_rounded_or_oversized_input() {
    let client = Client::new(
        "localhost:12345",
        "probe-1",
        Some("JR_MISSING_FOR_TEST"),
        Duration::from_secs(1),
    )
    .unwrap();
    for input in [
        json!([-9007199254740992_i64]),
        json!({"n":9007199254740992_u64}),
        json!("x".repeat(1048576)),
    ] {
        let error = client.submit("test-1", "echo", &input).err().unwrap();
        assert_eq!(error.kind, Kind::Input);
        assert_eq!(error.job.id, "test-1");
    }
    for unsafe_float in [
        f64::NAN,
        f64::INFINITY,
        f64::NEG_INFINITY,
        9007199254740992.0,
    ] {
        assert_eq!(number(unsafe_float), Err(Kind::Input));
    }
    assert_eq!(number(-1.25), Ok(json!(-1.25)));
}
