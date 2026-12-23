use jr_client::{Client, Error, Job, Kind, Value, json};
use std::env;
use std::sync::Arc;
use std::sync::atomic::{AtomicBool, Ordering};
use std::time::Duration;

fn main() {
    let args: Vec<_> = env::args().collect();
    let (op, id, action) = (&args[1], &args[2], &args[3]);
    let data: Value = args[4].parse().unwrap();
    let address = env::var("JR_ADDRESS").unwrap();
    let instance = env::var("JR_INSTANCE").unwrap();
    let timeout = Duration::from_secs_f64(env::var("JR_TIMEOUT").unwrap().parse().unwrap());
    let client = Client::new(&address, &instance, Some("JR_USER"), timeout).unwrap();
    let check = |job: &Job| {
        assert_eq!(job.address.to_string(), address);
        assert_eq!(job.instance, instance);
        assert_eq!(job.id, *id);
    };
    let error = |err: Error| {
        check(&err.job);
        eprintln!("{err:?}");
        let kind = match err.kind {
            Kind::Business(status) => {
                return json!({"kind":"business", "status":format!("{status:?}").to_lowercase()});
            }
            Kind::NotFound => "not_found".into(),
            other => format!("{other:?}").to_lowercase(),
        };
        json!({"kind":kind, "status":null})
    };
    if op == "call" {
        let result = client
            .call(id, action, &data)
            .map(|value| json!({"result":value}))
            .unwrap_or_else(error);
        println!("{result}");
        return;
    }
    let reply = match op.as_str() {
        "submit" => client.submit(id, action, &data),
        "query" => client.query(id),
        "wait" => client.wait(id, None),
        "interrupt" => {
            let flag = Arc::new(AtomicBool::new(false));
            let stop = flag.clone();
            std::thread::spawn(move || {
                std::thread::sleep(Duration::from_millis(100));
                stop.store(true, Ordering::Relaxed);
            });
            client.wait(id, Some(&flag))
        }
        _ => panic!("unknown test operation"),
    };
    let output = reply
        .map(|r| {
            check(&r.job);
            json!({"status":format!("{:?}", r.status).to_lowercase(),"result":r.result,
                "taskId":r.task_id, "executionId": r.execution_id})
        })
        .unwrap_or_else(error);
    println!("{output}");
}
