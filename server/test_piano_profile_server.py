import json
import os
import tempfile
import threading
import unittest
import urllib.request
from datetime import datetime
from urllib.error import HTTPError

from server.song_override_server import make_server, read_songs, save_profiles, save_song


def song(title: str) -> dict:
    return {
        'id': 'school-bell',
        'title': 'School Bell',
        'titleKo': title,
        'key': 'C',
        'tempo': 100,
        'timeSignature': [4, 4],
        'notes': [{'pitch': 60, 'duration': 4, 'finger': 5}],
    }


def profiles(name: str, d4_hz: float) -> dict:
    return {
        'activeId': 'home',
        'referenceA4Hz': 445,
        'calibratedToleranceCents': 30,
        'updatedAt': '2026-11-30T00:00:00.000Z',
        'profiles': [
            {
                'id': 'home',
                'name': name,
                'updatedAt': '2026-11-30T00:00:00.000Z',
                # D4 stored on A4's pitch on purpose. The server must keep it.
                'notes': {'62': d4_hz, '60': 261.6},
            }
        ],
    }


class ProfileStoreTests(unittest.TestCase):
    def test_omitted_bounds_default_to_f3_c6_and_a_distant_pitch_is_kept(self):
        with tempfile.TemporaryDirectory() as root:
            when = datetime(2026, 11, 30, 16, 0, 0)
            document = profiles('미니', 3500.0)
            document['profiles'][0]['notes']['53'] = 80.0
            document['profiles'][0]['notes']['84'] = 4000.0
            self.assertNotIn('lowMidi', document['profiles'][0])
            save_profiles(root, document, when)
            with open(os.path.join(root, 'piano-profiles', 'profiles.json'), encoding='utf-8') as handle:
                saved = json.load(handle)
            profile = saved['profiles'][0]
            self.assertEqual(profile['lowMidi'], 53)
            self.assertEqual(profile['highMidi'], 84)
            self.assertEqual(profile['notes']['62'], 3500)
            self.assertEqual(profile['notes']['53'], 80)
            self.assertEqual(profile['notes']['84'], 4000)

            fingerprinted = profiles('지문', 706.0)
            fingerprinted['profiles'][0]['fingerprints'] = {
                '53': [
                    {'hz': 706.0, 'strength': 1},
                    {'hz': 353.0, 'strength': 0.4},
                    {'hz': 177.0, 'strength': 0.2},
                ]
            }
            save_profiles(root, fingerprinted, when)
            with open(os.path.join(root, 'piano-profiles', 'profiles.json'), encoding='utf-8') as handle:
                saved_fp = json.load(handle)
            peaks = saved_fp['profiles'][0]['fingerprints']['53']
            self.assertEqual(peaks[0]['hz'], 706)
            self.assertEqual(len(peaks), 3)
            self.assertEqual(saved_fp['profiles'][0]['notes']['62'], 706)

            banded = profiles('공명', 440.0)
            banded['profiles'][0]['resonanceLowHz'] = 250
            banded['profiles'][0]['resonanceHighHz'] = 340
            save_profiles(root, banded, when)
            with open(os.path.join(root, 'piano-profiles', 'profiles.json'), encoding='utf-8') as handle:
                saved_band = json.load(handle)
            self.assertEqual(saved_band['profiles'][0]['resonanceLowHz'], 250)
            self.assertEqual(saved_band['profiles'][0]['resonanceHighHz'], 340)

            broken = profiles('깨짐', 440.0)
            broken['profiles'][0]['resonanceLowHz'] = 400
            broken['profiles'][0]['resonanceHighHz'] = 100
            with self.assertRaises(ValueError):
                save_profiles(root, broken, when)

            inverted = profiles('나쁨', 440.0)
            inverted['profiles'][0]['lowMidi'] = 84
            inverted['profiles'][0]['highMidi'] = 53
            with self.assertRaises(ValueError):
                save_profiles(root, inverted, when)
    def test_replacing_profiles_copies_the_previous_file_into_a_dated_folder(self):
        with tempfile.TemporaryDirectory() as root:
            when = datetime(2026, 11, 30, 15, 4, 5)
            self.assertIsNone(save_profiles(root, profiles('집 피아노', 440.0), when))
            folder = save_profiles(root, profiles('집 피아노', 445.2), when)
            self.assertEqual(folder, '20261130-150405')
            backup_path = os.path.join(root, 'piano-profile-backups', '20261130-150405', 'profiles.json')
            with open(backup_path, encoding='utf-8') as handle:
                previous = json.load(handle)
            self.assertEqual(previous['profiles'][0]['notes']['62'], 440.0)
            current_path = os.path.join(root, 'piano-profiles', 'profiles.json')
            with open(current_path, encoding='utf-8') as handle:
                current = json.load(handle)
            self.assertEqual(current['profiles'][0]['name'], '집 피아노')
            self.assertEqual(current['profiles'][0]['notes']['62'], 445.2)
            self.assertFalse(os.path.exists(os.path.join(root, 'song-overrides')))
            self.assertFalse(os.path.exists(os.path.join(root, 'song-backups')))
            self.assertFalse(os.path.exists(os.path.join(root, '.secrets')))

    def test_saving_profiles_does_not_change_an_existing_song(self):
        with tempfile.TemporaryDirectory() as root:
            save_song(root, song('그대로'), datetime(2026, 1, 1, 0, 0, 0))
            song_path = os.path.join(root, 'song-overrides', 'school-bell.json')
            with open(song_path, encoding='utf-8') as handle:
                before = handle.read()
            save_profiles(root, profiles('집 피아노', 880.0), datetime(2026, 11, 30, 1, 2, 3))
            with open(song_path, encoding='utf-8') as handle:
                after = handle.read()
            self.assertEqual(before, after)
            self.assertEqual(read_songs(root)['school-bell']['titleKo'], '그대로')
            self.assertFalse(os.path.isdir(os.path.join(root, 'song-backups')))

    def test_http_profile_write_is_public_and_a_second_put_backs_up(self):
        with tempfile.TemporaryDirectory() as root:
            token_path = os.path.join(root, 'admin-token')
            with open(token_path, 'w', encoding='utf-8') as handle:
                handle.write('test-token\n')
            server = make_server('127.0.0.1', 0, root, token_path)
            thread = threading.Thread(target=server.serve_forever, daemon=True)
            thread.start()
            port = server.server_address[1]
            base = f'http://127.0.0.1:{port}/api/piano-profiles'
            try:
                public = self._request(base, 'GET', None, None)
                self.assertEqual(public.status, 200)
                self.assertEqual(json.loads(public.body)['profiles'], [])

                open_write = self._request(base, 'PUT', profiles('집 피아노', 440.0), None)
                self.assertEqual(open_write.status, 200)
                self.assertEqual(json.loads(open_write.body)['backedUp'], False)
                self.assertNotIn(b'test-token', open_write.body)

                rejected = self._request(
                    base,
                    'PUT',
                    {**profiles('집 피아노', 440.0), 'calibratedToleranceCents': 10},
                    'test-token',
                )
                self.assertEqual(rejected.status, 400)

                first = self._request(base, 'PUT', profiles('집 피아노', 440.0), 'test-token')
                self.assertEqual(first.status, 200)
                self.assertEqual(json.loads(first.body)['backedUp'], True)
                second = self._request(base, 'PUT', profiles('집 피아노', 880.0), None)
                payload = json.loads(second.body)
                self.assertEqual(second.status, 200)
                self.assertEqual(payload['backedUp'], True)
                backup_dir = os.path.join(root, 'piano-profile-backups', payload['backupFolder'])
                with open(os.path.join(backup_dir, 'profiles.json'), encoding='utf-8') as handle:
                    backed = json.load(handle)
                self.assertEqual(backed['profiles'][0]['notes']['62'], 440.0)
                listed = self._request(base, 'GET', None, None)
                body = json.loads(listed.body)
                self.assertEqual(body['profiles'][0]['notes']['62'], 880.0)
                self.assertEqual(body['profiles'][0]['name'], '집 피아노')
                self.assertEqual(body['referenceA4Hz'], 445)
                self.assertFalse(os.path.exists(os.path.join(root, 'song-overrides')))
            finally:
                server.shutdown()
                server.server_close()

    def test_profile_write_succeeds_when_the_admin_token_file_is_missing(self):
        with tempfile.TemporaryDirectory() as root:
            token_path = os.path.join(root, 'missing-token')
            server = make_server('127.0.0.1', 0, root, token_path)
            thread = threading.Thread(target=server.serve_forever, daemon=True)
            thread.start()
            port = server.server_address[1]
            try:
                result = self._request(
                    f'http://127.0.0.1:{port}/api/piano-profiles',
                    'PUT',
                    profiles('집 피아노', 440.0),
                    None,
                )
                self.assertEqual(result.status, 200)
                songs = self._request(
                    f'http://127.0.0.1:{port}/api/song-overrides/school-bell',
                    'PUT',
                    {
                        'id': 'school-bell',
                        'title': 'School Bell',
                        'titleKo': '학교',
                        'key': 'C',
                        'tempo': 100,
                        'timeSignature': [4, 4],
                        'notes': [],
                    },
                    None,
                )
                self.assertEqual(songs.status, 503)
            finally:
                server.shutdown()
                server.server_close()

    def _request(self, url: str, method: str, payload: dict | None, token: str | None):
        data = None if payload is None else json.dumps(payload).encode('utf-8')
        headers = {}
        if data is not None:
            headers['Content-Type'] = 'application/json'
        if token is not None:
            headers['X-Piano-Admin-Token'] = token
        request = urllib.request.Request(url, data=data, headers=headers, method=method)
        try:
            with urllib.request.urlopen(request) as response:
                return _HttpResult(response.status, response.read())
        except HTTPError as error:
            return _HttpResult(error.code, error.read())


class _HttpResult:
    def __init__(self, status: int, body: bytes):
        self.status = status
        self.body = body


if __name__ == '__main__':
    unittest.main()
