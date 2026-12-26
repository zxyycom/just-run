"""受信插件的串行入口。协议独占 stdout；不保留上一项的输入、输出或异常。"""

from contextlib import redirect_stderr, redirect_stdout
import io
import json
import os
from pathlib import Path
import runpy
import sys
import warnings


def reply(line):
    number, packet, *mode = json.loads(line)
    protocol = sys.stdout

    def supplement():
        print(json.dumps([number, "fields"]), file=protocol, flush=True)
        key, values = json.loads(sys.stdin.readline())
        if number != key:
            raise ValueError("补充字段请求号不匹配")
        return values

    diagnostics = io.StringIO(newline=os.linesep)
    with redirect_stdout(diagnostics), redirect_stderr(diagnostics), warnings.catch_warnings():
        try:
            value = execute(packet, supplement) if mode == ["deferred"] else execute(packet)
            return json.dumps([number, 0, diagnostics.getvalue(), value], ensure_ascii=False, allow_nan=False)
        except SystemExit as exc:
            code = exc.code if isinstance(exc.code, int) else 1
            if not isinstance(exc.code, int):
                print(exc.code, file=sys.stderr)
        except Exception as exc:
            code = 1
            print(f"{type(exc).__name__}: {exc}", file=sys.stderr)
    return json.dumps([number, code, diagnostics.getvalue(), None], ensure_ascii=False)


if __name__ == "__main__":
    sys.argv.pop(0)
    sys.path[0] = str(Path(sys.argv[0]).parent)
    execute = runpy.run_path(sys.argv[0])["execute"]
    print(json.dumps(["ready", os.getpid()]), flush=True)
    for request in sys.stdin:
        print(reply(request), flush=True)
        del request
