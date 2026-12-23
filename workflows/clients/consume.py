"""独立虚拟环境中的消费方。标准输出只写测试结果。"""
import json
import os
import sys
from threading import Event, Timer

from jr_client import Client, Error

op, job_id, action, payload = sys.argv[1:]
address = os.environ["JR_ADDRESS"]
instance = os.environ["JR_INSTANCE"]
client = Client(address, instance, "JR_USER", float(os.environ["JR_TIMEOUT"]))
try:
    if op == "call":
        print(json.dumps({"result": client.call(job_id, action, json.loads(payload))}))
        sys.exit()
    if op == "submit":
        receipt = client.submit(job_id, action, json.loads(payload))
    elif op == "query":
        receipt = client.query(job_id)
    elif op == "wait":
        receipt = client.wait(job_id)
    elif op == "interrupt":
        stop = Event()
        Timer(0.1, stop.set).start()
        receipt = client.wait(job_id, cancel=stop)
    else:
        raise ValueError("unknown test operation")
    job = receipt.job
    result = {"status": receipt.status, "result": receipt.result,
              "taskId": receipt.task_id, "executionId": receipt.execution_id}
except Error as error:
    print(repr(error), file=sys.stderr)
    job = error.job
    result = {"kind": error.kind, "status": error.status}

if (job.address, job.instance, job.id) != (address, instance, job_id):
    raise RuntimeError("lost job identity")
print(json.dumps(result))
