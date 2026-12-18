import math
import unittest

from jr_client import Client, Error


class InputTest(unittest.TestCase):
    def test_no_authority_from_url(self):
        for addr in ("http://example.org:80", "127.0.0.1:0", "127.0.0.1:80/x",
                     "http://someone@127.0.0.1:9000", "localhost:80?token=private"):
            with self.assertRaises(Error) as failed:
                Client(addr, "probe-1")
            self.assertEqual(failed.exception.kind, "input")
            self.assertNotIn("private", repr(failed.exception))

    def test_no_silent_json_conversion(self):
        # 没有凭据：未在本地拦住的输入会得到不同类别，且不能连接。
        client = Client("localhost:12345", "probe-1", "JR_MISSING_FOR_TEST")
        for value in (math.nan, math.inf, -math.inf, -2**53, 2**53, [1, {1: "private"}],
                      "\ud800", ("tuple",), "x" * 1048576):
            with self.assertRaises(Error) as failed:
                client.submit("test-1", "echo", value)
            self.assertEqual(failed.exception.kind, "input")
            self.assertEqual(failed.exception.job.id, "test-1")
            self.assertNotIn("private", repr(failed.exception))
