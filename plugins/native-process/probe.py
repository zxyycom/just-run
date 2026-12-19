"""生命周期测试用受控故障和文件屏障，不依赖媒体库。"""

import os
from pathlib import Path
import sys
import time


def execute(packet):
    item = packet["input"]
    with Path("seen").open("a", encoding="utf-8") as log:
        print(item["key"], file=log)
    if item.get("wait"):
        stop = time.monotonic() + 10
        while not Path("release").exists():
            if time.monotonic() > stop:
                sys.exit("测试屏障超时")
            time.sleep(0.01)
    if item.get("crash"):
        print("worker lost", file=sys.__stderr__, flush=True)
        os._exit(37)
    if item.get("wrong"):
        print('[0, 0, "", "wrong"]', file=sys.__stdout__, flush=True)
        os._exit(0)
    return item["key"]
