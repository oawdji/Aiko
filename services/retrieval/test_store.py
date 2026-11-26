import os
import tempfile
import unittest

import numpy as np

from services.retrieval.store import VectorStore


class VectorStoreTests(unittest.TestCase):
    def setUp(self) -> None:
        self.tmp = tempfile.TemporaryDirectory()
        self.store = VectorStore(os.path.join(self.tmp.name, "vectors.db"))

    def tearDown(self) -> None:
        self.tmp.cleanup()

    def test_upsert_search_and_collection_isolation(self) -> None:
        vectors = np.eye(2, dtype=np.float32)
        self.store.upsert(
            ["对话记忆", "书籍正文"],
            [
                {"timestamp": "2026-11-01T00:00:00Z", "source": "chat-turn", "kind": "memory"},
                {"timestamp": "2026-11-01T00:00:00Z", "source": "book:book_1", "kind": "book:book_1"},
            ],
            vectors,
        )

        memory_hits = self.store.search(vectors[0], top_k=5)
        book_hits = self.store.search(vectors[1], top_k=5, kind="book:book_1")
        self.assertEqual([hit.text for hit in memory_hits], ["对话记忆"])
        self.assertEqual([hit.text for hit in book_hits], ["书籍正文"])

    def test_clear_only_removes_dialogue_vectors(self) -> None:
        vectors = np.eye(2, dtype=np.float32)
        self.store.upsert(
            ["对话记忆", "书籍正文"],
            [
                {"timestamp": "2026-11-01T00:00:00Z", "source": "chat-turn", "kind": "memory"},
                {"timestamp": "2026-11-01T00:00:00Z", "source": "book:book_1", "kind": "book:book_1"},
            ],
            vectors,
        )

        self.assertEqual(self.store.clear(), 1)
        self.assertEqual(self.store.count(), 1)
        self.assertEqual(self.store.delete_kind("book:book_1"), 1)
        self.assertEqual(self.store.count(), 0)


if __name__ == "__main__":
    unittest.main()
