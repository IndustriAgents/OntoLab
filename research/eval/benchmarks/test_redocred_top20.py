"""Regression cases for the fixed-time claim queue scorer."""
import unittest

from redocred_top20 import review


class ReviewBudget(unittest.TestCase):
    def test_exact_budget_charges_duplicate_and_unclear_cards_then_stops(self):
        def verdict(subject, elapsed, verified=True):
            return {"verified": verified, "elapsedMs": elapsed, "canonicalSubject": subject, "canonicalObject": "River"}

        ids = ["first", "alias", "unclear", "slow", "cheap"]
        records = {"queues": {"test": ids},
                   "cards": {key: {"doc": "1", "property": "P1"} for key in ids},
                   "verdicts": dict(zip(ids, [verdict("Bay", 300), verdict(" BAY ", 200),
                                              verdict("", 500, False), verdict("Lake", 2000), verdict("Park", 10)]))}
        _, one_second = review(records, "test", 1)
        self.assertEqual((one_second["completed"], one_second["unique_supported"], one_second["duplicates"],
                          one_second["unverified"]), (3, 1, 1, 1))
        self.assertEqual(review(records, "test", 2)[1]["completed"], 3)
        self.assertEqual(review(records, "test", None)[1]["unique_supported"], 3)
