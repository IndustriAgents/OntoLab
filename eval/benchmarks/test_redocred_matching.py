"""Regression cases for source-anchored and strict entity matching."""
import unittest
from redocred import fact_sets


class EntityMatchingTest(unittest.TestCase):
    def test_scoring_variants_and_collisions(self):
        sentences = [["The", "Prize", "went", "to", "A", "on", "May", "1", ",", "2020", "."]]
        def mention(name, start, end):
            return {"name": name, "sent_id": 0, "pos": [start, end]}
        doc = {"sents": sentences, "vertexSet": [[mention("Prize", 1, 2)], [mention("A", 4, 5)],
                                               [mention("May 1 , 2020", 6, 10)]],
               "labels": [{"h": 1, "r": "p", "t": 0}, {"h": 0, "r": "q", "t": 2}]}
        rows = [("A", "p", "The Prize"), ("Prize", "q", "May 1, 2020"), ("The A", "p", "The Prize")]
        strict, gold = fact_sets(doc, rows)
        source, _ = fact_sets(doc, rows, "source")
        self.assertEqual(len(strict & gold), 0)
        self.assertEqual(len(source & gold), 2)
        self.assertEqual(len(source), 3)
        doc["vertexSet"].append([mention("The Prize", 0, 2)])
        colliding, _ = fact_sets(doc, rows, "source")
        self.assertNotIn((1, "p", 0), colliding)
        self.assertNotIn((1, "p", 3), colliding)


if __name__ == "__main__":
    unittest.main()
