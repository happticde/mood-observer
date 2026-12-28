import unittest

from check_docs import check


class DocumentationTests(unittest.TestCase):
    def setUp(self):
        self.docs = {
            "README.md": "[Decisions](docs/product/product-decisions.md#version-010)\n"
                         "[Source](client) and D-001, F-002",
            "docs/product/product-decisions.md": "# Version 0.1.0\n| D-001 | Keep both taps |",
            "docs/product/feature-catalog.md": "| F-001 | Configure | None |\n"
                                               "| F-002 | Record | F-001 |",
        }

    def verify(self):
        check(self.docs, set(self.docs) | {"client/offline.ts"})

    def test_links_and_dependencies(self):
        self.docs["README.md"] += "\n[Home](#home-1)\n# Home\n# Home\n```\n[x](missing)\n```"
        self.verify()

    def test_bad_references(self):
        for value in ("[x](missing.md)", "[x](#missing)", "[x]( missing.md )",
                      "[x]( #missing )", "D-999", "F-999"):
            with self.subTest(value=value), self.assertRaisesRegex(ValueError, "README.md"):
                self.docs["README.md"] = value
                self.verify()

    def test_invalid_catalogs(self):
        for name, row in [
            ("product-decisions", "| D-001 | Duplicate |"),
            ("feature-catalog", "| F-001 | Duplicate | None |"),
            ("feature-catalog", "  | F-002 | Duplicate | None |"),
            ("feature-catalog", "| F-003 | Unknown | F-999 |"),
            ("feature-catalog", "| F-003 | Wrong type | D-001 |"),
        ]:
            with self.subTest(row=row), self.assertRaisesRegex(ValueError, name):
                copy = self.docs.copy()
                copy[f"docs/product/{name}.md"] += "\n" + row
                check(copy, set(copy) | {"client/offline.ts"})

    def test_cycle(self):
        catalog = "docs/product/feature-catalog.md"
        self.docs[catalog] = self.docs[catalog].replace("None", "F-002")
        with self.assertRaisesRegex(ValueError, "cycle"):
            self.verify()


if __name__ == "__main__":
    unittest.main()
