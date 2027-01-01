import os
import stat
import tempfile
import unittest
from pathlib import Path
from unittest import mock

import app


class TestMediaFetchServer(unittest.TestCase):
    def test_detect_platform(self) -> None:
        self.assertEqual(
            app.detect_platform("https://www.youtube.com/watch?v=jNQXAC9IVRw"),
            "youtube",
        )
        self.assertEqual(app.detect_platform("https://youtu.be/jNQXAC9IVRw"), "youtube")
        self.assertEqual(
            app.detect_platform("https://www.facebook.com/photo/?fbid=12345"),
            "facebook",
        )
        self.assertEqual(
            app.detect_platform("https://www.instagram.com/p/DhVxIWXRvCK/"),
            "instagram",
        )
        with self.assertRaises(ValueError):
            app.detect_platform("https://example.com/video")
        with self.assertRaises(ValueError):
            app.detect_platform("ftp://youtube.com/watch?v=123")

    def test_extract_instagram_shortcode(self) -> None:
        self.assertEqual(
            app.extract_instagram_shortcode("https://www.instagram.com/p/DhVxIWXRvCK/"),
            "DhVxIWXRvCK",
        )
        self.assertEqual(
            app.extract_instagram_shortcode("https://instagram.com/reel/CxAbC123/?igsh=1"),
            "CxAbC123",
        )
        self.assertIsNone(
            app.extract_instagram_shortcode("https://www.youtube.com/watch?v=abc")
        )

    def test_facebook_scontent_filtering_skips_avatars(self) -> None:
        html = """
        <img src="https://scontent.fepa1-1.fna.fbcdn.net/v/t1.30497-1/avatar.jpg" />
        <img src="https://scontent.fepa1-1.fna.fbcdn.net/v/t39.30808-6/s50x50/thumb.jpg" />
        <img src="https://scontent.fepa1-1.fna.fbcdn.net/v/t39.30808-6/full_1440_dst-jpg.jpg?oe=123" />
        """
        best = app.find_facebook_scontent_image_url(html)
        self.assertEqual(
            best,
            "https://scontent.fepa1-1.fna.fbcdn.net/v/t39.30808-6/full_1440_dst-jpg.jpg?oe=123",
        )

    def test_parse_progress_line(self) -> None:
        parsed = app.parse_progress_line("PROG| 45.2%| 3.45MiB/s|00:12|downloading")
        self.assertIsNotNone(parsed)
        assert parsed is not None
        self.assertAlmostEqual(parsed["percent"], 45.2)
        self.assertEqual(parsed["speed"], "3.45MiB/s")
        self.assertEqual(parsed["eta"], "00:12")
        self.assertEqual(parsed["status"], "downloading")

        finished = app.parse_progress_line("PROG|100.0%|NA|N/A|finished\r\n")
        self.assertIsNotNone(finished)
        assert finished is not None
        self.assertAlmostEqual(finished["percent"], 100.0)
        self.assertIsNone(finished["speed"])
        self.assertIsNone(finished["eta"])
        self.assertEqual(finished["status"], "finished")

        self.assertIsNone(app.parse_progress_line("not a progress line"))

    def test_parse_mediafetch_file_line(self) -> None:
        self.assertEqual(
            app.parse_mediafetch_file_line('MEDIAFETCH_FILE:"/tmp/mediafetch/Video \\"Test\\".mp4"'),
            '/tmp/mediafetch/Video "Test".mp4',
        )
        self.assertEqual(
            app.parse_mediafetch_file_line("MEDIAFETCH_FILE:/tmp/mediafetch/simple.mp3"),
            "/tmp/mediafetch/simple.mp3",
        )
        self.assertIsNone(app.parse_mediafetch_file_line("MEDIAFETCH_FILE:NA"))
        self.assertIsNone(app.parse_mediafetch_file_line("other output"))

    def test_resolve_js_runtime_prefers_node22_then_deno_then_node_then_quickjs(self) -> None:
        def which_all(name: str) -> str | None:
            return {
                "node22": "/usr/local/bin/node22",
                "qjs": "/usr/bin/qjs",
                "deno": "/usr/bin/deno",
                "node": "/usr/bin/node",
            }.get(name)

        with mock.patch.object(app.shutil, "which", side_effect=which_all):
            self.assertEqual(app.resolve_js_runtime(), "node:/usr/local/bin/node22")

        def which_deno(name: str) -> str | None:
            return {"deno": "/usr/bin/deno", "node": "/usr/bin/node", "qjs": "/usr/bin/qjs"}.get(name)

        with mock.patch.object(app.shutil, "which", side_effect=which_deno):
            self.assertEqual(app.resolve_js_runtime(), "deno:/usr/bin/deno")

        def which_node(name: str) -> str | None:
            return {"node": "/usr/bin/node", "qjs": "/usr/bin/qjs"}.get(name)

        with mock.patch.object(app.shutil, "which", side_effect=which_node):
            self.assertEqual(app.resolve_js_runtime(), "node:/usr/bin/node")

        def which_qjs(name: str) -> str | None:
            return {"qjs": "/usr/bin/qjs"}.get(name)

        with mock.patch.object(app.shutil, "which", side_effect=which_qjs):
            self.assertEqual(app.resolve_js_runtime(), "quickjs:/usr/bin/qjs")

        with mock.patch.object(app.shutil, "which", return_value=None):
            self.assertIsNone(app.resolve_js_runtime())

    def test_build_download_args_with_js_runtime_and_cookies(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            cookies = Path(tmp) / "cookies.txt"
            cookies.write_text("# Netscape HTTP Cookie File\n", encoding="utf-8")

            args = app.build_download_args(
                url="https://www.youtube.com/watch?v=jNQXAC9IVRw",
                media_format="mp4",
                output_dir=Path(tmp),
                video_height=720,
                ffmpeg_path="/usr/bin/ffmpeg",
                js_runtime="quickjs:/usr/bin/qjs",
                cookies_file=cookies,
            )

            self.assertIn("--js-runtimes", args)
            idx = args.index("--js-runtimes")
            self.assertEqual(args[idx + 1], "quickjs:/usr/bin/qjs")
            self.assertIn("--cookies", args)
            self.assertIn("--merge-output-format", args)
            self.assertIn("mp4", args)
            self.assertIn("--ffmpeg-location", args)

            info_args = app.build_info_args(
                url="https://www.youtube.com/watch?v=jNQXAC9IVRw",
                js_runtime="quickjs:/usr/bin/qjs",
                cookies_file=cookies,
            )
            self.assertIn("--extractor-args", info_args)
            self.assertIn("youtube:player_skip=js", info_args)
            self.assertNotIn("--js-runtimes", info_args)

            mp3_args = app.build_download_args(
                url="https://www.youtube.com/watch?v=jNQXAC9IVRw",
                media_format="mp3",
                output_dir=Path(tmp),
                audio_bitrate=320,
                node_path="/usr/bin/node",
            )
            self.assertIn("--js-runtimes", mp3_args)
            mp3_idx = mp3_args.index("--js-runtimes")
            self.assertEqual(mp3_args[mp3_idx + 1], "node:/usr/bin/node")
            self.assertIn("--audio-format", mp3_args)
            self.assertIn("mp3", mp3_args)
            self.assertIn("320K", mp3_args)
            self.assertIn("--embed-thumbnail", mp3_args)
            self.assertIn("--add-metadata", mp3_args)

    def test_load_media_rules_reads_shared_json(self) -> None:
        rules = app.load_media_rules()
        self.assertEqual(rules["concurrentFragments"], 4)
        self.assertEqual(rules["retries"], 3)
        self.assertEqual(rules["fragmentRetries"], 3)
        self.assertEqual(rules["extractorRetries"], 2)
        self.assertEqual(rules["trimFilenames"], 120)
        self.assertEqual(rules["outputTemplate"], "%(title).80s.%(ext)s")
        self.assertIn("protocol^=m3u8", rules["mp4SelectorYoutubeCookiesWithHeight"])
        self.assertIn("protocol^=m3u8", rules["mp4SelectorYoutubeCookiesBest"])
        self.assertEqual(
            rules["mp3FormatYoutubeCookies"],
            "bestaudio[protocol^=m3u8]/bestaudio/best",
        )

    def test_temp_cookies_copy_creates_writable_copy_and_deletes_on_exit(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            tmp_dir = Path(tmp) / "tmp_work"
            src = Path(tmp) / "cookies.txt"
            content = "# Netscape HTTP Cookie File\n.youtube.com\tTRUE\t/\tTRUE\t0\tSID\txyz\n"
            src.write_text(content, encoding="utf-8")
            os.chmod(src, 0o444)

            try:
                with mock.patch.object(app, "TMP_DIR", tmp_dir):
                    with app.temp_cookies_copy(src) as copied:
                        self.assertIsNotNone(copied)
                        assert copied is not None
                        self.assertNotEqual(copied, src)
                        self.assertEqual(copied.parent, tmp_dir)
                        self.assertTrue(copied.is_file())
                        self.assertEqual(copied.read_text(encoding="utf-8"), content)
                        self.assertTrue(bool(copied.stat().st_mode & stat.S_IWUSR))
                        # Confirm it can actually be opened for writing
                        with copied.open("a", encoding="utf-8") as fh:
                            fh.write("# appended\n")
                        copied_path = copied

                    self.assertFalse(copied_path.exists())

                    with app.temp_cookies_copy(None) as none_copy:
                        self.assertIsNone(none_copy)

                    missing = Path(tmp) / "does-not-exist.txt"
                    with app.temp_cookies_copy(missing) as missing_copy:
                        self.assertIsNone(missing_copy)
            finally:
                os.chmod(src, 0o600)


if __name__ == "__main__":
    unittest.main()
