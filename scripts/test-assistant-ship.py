# A failed health probe or restart during a release must restore the old version before reporting success.
import importlib.util
from pathlib import Path
import unittest

spec = importlib.util.spec_from_file_location("ship", Path(__file__).with_name("assistant-ship.py"))
ship = importlib.util.module_from_spec(spec)
spec.loader.exec_module(ship)


class Fake:
    def __init__(self):
        self.events = []
        self.fail = set()

    def stage(self, phase):
        self.events.append(phase)
        if phase in self.fail:
            raise RuntimeError(phase)


class Tests(unittest.TestCase):
    def test_failure(self):
        fake = Fake()
        fake.fail.add("health")
        self.assertEqual(ship.transaction(fake), ("rolled_back", "health"))
        self.assertEqual(fake.events[-2:], ["restore", "check_previous"])

    def test_interruption(self):
        fake = Fake()
        self.assertEqual(ship.transaction(fake, True)[0], "rolled_back")
        self.assertEqual(fake.events, ["restore", "check_previous"])

    def test_rollback_failure(self):
        fake = Fake()
        fake.fail.update(["activate", "check_previous"])
        self.assertEqual(ship.transaction(fake)[0], "incident")

    def test_ok(self):
        fake = Fake()
        self.assertEqual(ship.transaction(fake)[0], "live")
        self.assertEqual(fake.events, ["activate", "health"])


if __name__ == "__main__":
    unittest.main()
