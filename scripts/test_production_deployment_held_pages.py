import copy
import hashlib
import importlib.util
import json
import pathlib
import posixpath
import re
import shutil
import subprocess
import tempfile
import unittest
import zipfile
from unittest import mock

import production_deployment_held_pages as held_pages
from production_deployment_core import ReleaseError
from staging_release import PRODUCTION_HOSTS, archive_files, digest, validate_config, verify_manifest

ROOT = pathlib.Path(__file__).resolve().parents[1]
CONFIG = 'config/production.json'
REPO_ID = '1428636965'
HELD = 'd' * 40
SOURCE = '0123456789abcdef0123456789abcdef01234567'
PORTALS = ('admin', 'ehr', 'lab', 'ocr', 'outreach', 'pharmacy', 'web')
REFUSED = held_pages.HeldPagesError


def load_build():
    spec = importlib.util.spec_from_file_location('frontend_build', ROOT / 'scripts/build-staging.py')
    build = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(build)
    return build


def plain_config():
    """Production's configuration without a held number, whether or not one is set today."""
    config = json.loads((ROOT / CONFIG).read_text(encoding='utf-8'))
    config.pop('page_build', None)
    return config


def git(folder, *args):
    return subprocess.run(['git', '-C', str(folder), '-c', 'user.name=Test', '-c', 'user.email=test@example.org',
                           '-c', 'commit.gpgsign=false', *args], check=True, capture_output=True, text=True).stdout.strip()


class PageBuildField(unittest.TestCase):
    def test_production_accepts_a_whole_commit_or_none(self):
        validate_config(plain_config(), 'production')
        validate_config({**plain_config(), 'page_build': HELD}, 'production')

    def test_anything_else_is_refused(self):
        for value in (None, '', HELD[:12], HELD[:39], HELD + 'd', HELD.upper(), HELD + '\n', 'main', 1, True, [HELD]):
            with self.assertRaisesRegex(ValueError, 'page_build', msg=repr(value)):
                validate_config({**plain_config(), 'page_build': value}, 'production')

    def test_staging_has_none(self):
        staging = json.loads((ROOT / 'config/staging.json').read_text(encoding='utf-8'))
        with self.assertRaisesRegex(ValueError, 'page_build'):
            validate_config({**staging, 'page_build': HELD}, 'staging')

    def test_only_the_portal_apps_keep_the_number(self):
        build, config = load_build(), plain_config()
        self.assertEqual(sorted(held_pages.PORTAL_APPS), sorted(PORTALS))
        for app, host in PRODUCTION_HOSTS.items():
            own = build.app_environment(config, 'production', app, host, SOURCE, {})
            kept = build.app_environment({**config, 'page_build': HELD}, 'production', app, host, SOURCE, {})
            if app == 'public':
                self.assertEqual(kept['NEXT_PUBLIC_HID_BUILD'], SOURCE[:12])
                self.assertEqual(kept, own)
            else:
                self.assertEqual(kept, {**own, 'VITE_HID_BUILD': HELD[:12]})


class Guard(unittest.TestCase):
    """The guard on real git repositories: a remote, and a checkout of one commit without history, as on GitHub."""

    def setUp(self):
        folder = tempfile.TemporaryDirectory()
        self.addCleanup(folder.cleanup)
        self.folder = pathlib.Path(folder.name)
        self.origin = self.folder / 'origin'
        self.origin.mkdir()
        git(self.origin, 'init', '--quiet', '--initial-branch=main')
        for name in ('build-staging.py', 'staging_release.py', 'production_deployment_held_pages.py'):
            (self.origin / 'scripts').mkdir(exist_ok=True)
            shutil.copy(ROOT / 'scripts' / name, self.origin / 'scripts' / name)
        for name in ('package.json', 'package-lock.json', 'tsconfig.base.json', '.gitignore', 'README.md',
                     'apps/patient-web/index.html', 'apps/patient-web/src/main.tsx', 'packages/ui/src/tokens.css',
                     'apps/public-web/app/page.tsx', 'docs/LOG.md', 'infra/cloudflare/src/worker.mjs'):
            self.write(name, name)
        self.live = self.commit(plain_config())
        self.app_environment = load_build().app_environment
        self.checkouts = 0

    def write(self, name, text):
        path = self.origin / name
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_text(text)

    def commit(self, config=None):
        if config is not None:
            self.write(CONFIG, json.dumps(config))
        git(self.origin, 'add', '--all')
        git(self.origin, 'commit', '--quiet', '--allow-empty', '-m', 'change')
        return git(self.origin, 'rev-parse', 'HEAD')

    def release(self, config=None):
        """Commit what was written, check that one commit out without history, and run the guard on it."""
        config = {**plain_config(), 'page_build': self.live} if config is None else config
        source = self.commit(config)
        self.checkouts += 1
        self.checkout = self.folder / ('checkout' + str(self.checkouts))
        subprocess.run(['git', 'clone', '--quiet', '--depth=1', self.origin.as_uri(), str(self.checkout)], check=True,
                       capture_output=True)
        with mock.patch('builtins.print'):
            held_pages.check_held_pages(self.checkout, config, source, self.app_environment)

    def refused(self, *words, config=None):
        with self.assertRaises(REFUSED) as caught:
            self.release(config)
        for word in (*words, 'take "page_build" out of config/production.json'):
            self.assertIn(word, str(caught.exception))

    def test_a_change_of_the_public_website_alone_is_let_through(self):
        self.write('apps/public-web/app/page.tsx', 'new')
        self.write('docs/LOG.md', 'new')
        self.write('README.md', 'new')
        self.write('infra/cloudflare/src/worker.mjs', 'new')
        self.write('config/production-release-dependencies.json', '{}')
        self.release()
        # The checkout had no history: the guard fetched the one commit it needed.
        self.assertEqual(git(self.checkout, 'cat-file', '-t', self.live), 'commit')

    def test_any_change_of_what_goes_into_a_portal_page_is_refused(self):
        for name in ('apps/patient-web/src/main.tsx', 'apps/patient-web/public/new.svg', 'packages/ui/src/tokens.css',
                     'package.json', 'package-lock.json', 'tsconfig.base.json', '.gitignore', '.npmrc',
                     'apps/other/new.ts', 'new-folder/new.ts', 'apps/public-web/public/brand/logo.png'):
            with self.subTest(name):
                before = git(self.origin, 'rev-parse', 'HEAD')
                self.write(name, 'new')
                self.refused(name)
                git(self.origin, 'reset', '--quiet', '--hard', before)

    def test_whatever_the_portal_takes_from_another_folder_counts(self):
        # Every relative path in the portal's and the packages' own code that leads out of them.
        outside = set()
        for folder in ('apps/patient-web', 'packages'):
            for path in (ROOT / folder).rglob('*'):
                name = path.relative_to(ROOT).as_posix()
                if ('node_modules' in path.parts or '__tests__' in path.parts or '.test.' in name
                        or path.suffix not in ('.ts', '.tsx', '.css', '.html', '.json')):
                    continue
                for target in re.findall(r'''['"(](\.\.?/[^'"()\s]+)''', path.read_text(encoding='utf-8')):
                    target = posixpath.normpath(posixpath.join(posixpath.dirname(name), target))
                    if not target.startswith(('apps/patient-web/', 'packages/')):
                        outside.update(target + end for end in ('', '.ts', '.tsx', '/index.ts') if (ROOT / (target + end)).is_file())
        self.assertIn('apps/public-web/public/brand/logo.png', outside)
        self.assertEqual([name for name in sorted(outside) if not held_pages.is_page_input(name)], [])

    def test_a_page_file_taken_away_or_moved_is_refused(self):
        git(self.origin, 'mv', 'apps/patient-web/src/main.tsx', 'apps/public-web/app/main.tsx')
        self.refused('apps/patient-web/src/main.tsx')

    def test_another_configuration_is_refused(self):
        config = {**plain_config(), 'page_build': self.live}
        changed = copy.deepcopy(config)
        changed['chat']['patientChatEnabled'] = not changed['chat']['patientChatEnabled']
        without = {k: v for k, v in config.items() if k != 'sentry_dsn'}
        for name, value in (('chat', changed), ('sentry_dsn', without),
                            ('turnstile_site_key', {**config, 'turnstile_site_key': '0x0'})):
            with self.subTest(name):
                self.refused(CONFIG, name, config=value)

    def test_other_settings_from_the_build_script_are_refused(self):
        current = self.app_environment

        def changed(config, environment, app, *rest):
            settings = current(config, environment, app, *rest)
            return {**settings, 'VITE_HID_NEW': 'on'} if app == 'lab' else settings
        self.app_environment = changed
        self.refused('lab VITE_HID_NEW')

    def test_a_commit_whose_own_pages_carried_another_number_is_refused(self):
        first = self.live
        self.live = self.commit({**plain_config(), 'page_build': first})
        self.refused('VITE_HID_BUILD')

    def test_a_commit_that_cannot_be_fetched_is_refused(self):
        self.refused('could not be fetched', config={**plain_config(), 'page_build': HELD})

    def test_without_page_build_nothing_is_run_or_fetched(self):
        self.write('apps/patient-web/src/main.tsx', 'new')
        with mock.patch.object(held_pages.subprocess, 'run', side_effect=AssertionError('no command expected')):
            held_pages.check_held_pages(self.origin, plain_config(), SOURCE, self.app_environment)


class Build(unittest.TestCase):
    """build-staging.py's own main, with the builds themselves stood in for."""

    def run_build(self, root, config, guard):
        build = load_build()
        for name, text in ((CONFIG, json.dumps(config)), ('package-lock.json', '{}'), ('infra/cloudflare/src/w.mjs', '')):
            (root / name).parent.mkdir(parents=True, exist_ok=True)
            (root / name).write_text(text)
        started = []

        def fake_run(command, cwd, env, stdout, stderr):
            app = 'public' if command[-1] == 'build:public-web' else command[-1].split('/')[-2]
            started.append(app)
            assets = root / 'apps/public-web/out' if app == 'public' else root / 'build/production' / app / 'assets'
            assets.mkdir(parents=True, exist_ok=True)
            (assets / 'index.html').write_text(env['NEXT_PUBLIC_HID_BUILD' if app == 'public' else 'VITE_HID_BUILD'])
            return subprocess.CompletedProcess(command, 0)

        def answers(*args, env=None):
            return next(answer for word, answer in (('status', ''), ('rev-parse', SOURCE), ('--version', 'v22.23.2'),
                                                    ('branch', 'main')) if word in args)
        with mock.patch.object(build, 'ROOT', root), mock.patch.object(build, 'run', answers), \
                mock.patch.object(build.subprocess, 'run', fake_run), mock.patch('builtins.print'), \
                mock.patch.object(build, 'check_held_pages', guard):
            try:
                build.main('production')
            except REFUSED:
                pass
        return started

    def test_portal_pages_keep_the_number_and_the_manifest_keeps_the_true_commit(self):
        with tempfile.TemporaryDirectory() as folder:
            root, guard = pathlib.Path(folder), mock.Mock()
            config = {**plain_config(), 'page_build': HELD}
            self.run_build(root, config, guard)
            self.assertEqual(guard.call_args.args[:3], (root, config, SOURCE))
            manifest = json.loads((root / 'build/production/manifest.json').read_text())
            self.assertEqual(manifest['source_commit'], SOURCE)
            for entry in manifest['entries']:
                number = SOURCE[:12] if entry['app'] == 'public' else HELD[:12]
                self.assertEqual(entry['files']['index.html'], hashlib.sha256(number.encode()).hexdigest(), entry['app'])
            # The Worker preparation and the deployment read the manifest through this, page_build included.
            verify_manifest(manifest, root / 'build/production', SOURCE, root / CONFIG, root / 'package-lock.json',
                            root / 'infra/cloudflare/src', 'production')

    def test_a_refusal_comes_before_any_build(self):
        with tempfile.TemporaryDirectory() as folder:
            guard = mock.Mock(side_effect=REFUSED('no'))
            self.assertEqual(self.run_build(pathlib.Path(folder), {**plain_config(), 'page_build': HELD}, guard), [])
            self.assertFalse((pathlib.Path(folder) / 'build').exists())


class FakeGitHub:
    def __init__(self, artifacts, runs=None, deploys=None):
        self.artifacts, self.runs, self.deploys = artifacts, runs or {}, deploys or {}

    def __call__(self, path):
        if path.startswith('actions/artifacts?'):
            assert 'name=production-frontends-' + HELD in path
            return {'total_count': len(self.artifacts), 'artifacts': self.artifacts}
        run_id = int(path.split('/')[2])
        if '/jobs?' in path:
            return {'jobs': [{'name': 'build', 'conclusion': 'success'},
                             {'name': 'deploy', 'conclusion': self.deploys.get(run_id, 'success')}]}
        return {'id': run_id, 'head_sha': HELD, 'event': 'push', 'head_branch': 'main',
                'path': '.github/workflows/production-frontends.yml', 'head_repository': {'id': int(REPO_ID)},
                **self.runs.get(run_id, {})}


def artifact(run_id, expired=False, **origin):
    return {'name': 'production-frontends-' + HELD, 'expired': expired,
            'workflow_run': {'id': run_id, 'head_sha': HELD, 'head_branch': 'main', **origin}}


class LiveRelease(unittest.TestCase):
    def run_of(self, *args, **kwargs):
        return held_pages.released_run(FakeGitHub(*args, **kwargs), HELD, REPO_ID)

    def test_the_run_that_put_the_commit_live(self):
        self.assertEqual(self.run_of([artifact(7)]), 7)
        self.assertEqual(self.run_of([artifact(7), artifact(9)]), 9)
        self.assertEqual(self.run_of([artifact(7), artifact(9)], deploys={9: 'failure'}), 7)

    def test_no_archive_or_an_expired_one_is_refused(self):
        for artifacts in ([], [artifact(7, expired=True)], [artifact(7), artifact(9, expired=True)]):
            with self.assertRaisesRegex(REFUSED, 'has no archives of a live release.*14 days.*take "page_build" out'):
                self.run_of(artifacts)

    def test_a_run_that_released_nothing_is_not_the_live_release(self):
        for deploy in ('failure', 'skipped', 'cancelled', None):
            with self.assertRaises(REFUSED, msg=deploy): self.run_of([artifact(7)], deploys={7: deploy})
        for change in ({'event': 'pull_request'}, {'head_branch': 'other'}, {'head_sha': 'e' * 40},
                       {'path': '.github/workflows/other.yml'}, {'head_repository': {'id': 1}}, {'head_repository': None}):
            with self.assertRaises(REFUSED, msg=change): self.run_of([artifact(7)], runs={7: change})
        for origin in ({'head_sha': 'e' * 40}, {'head_branch': 'other'}):
            with self.assertRaises(REFUSED, msg=origin): self.run_of([artifact(7, **origin)])

    def find(self, config, get):
        with tempfile.TemporaryDirectory() as folder:
            output = pathlib.Path(folder) / 'output'
            output.touch()
            env = {'GITHUB_REPOSITORY': 'D-Eminence/health', 'GITHUB_REPOSITORY_ID': REPO_ID, 'GITHUB_OUTPUT': str(output)}
            with mock.patch.object(held_pages, 'read_config', return_value=config), mock.patch('builtins.print'), \
                    mock.patch('production_deployment_core.GitHub') as github:
                github.return_value.get = get
                held_pages.main(['find'], env)
            return output.read_text(), github.called

    def test_the_workflow_gets_the_run_and_the_commit(self):
        self.assertEqual(self.find({'page_build': HELD}, FakeGitHub([artifact(7)])),
                         ('page_build=' + HELD + '\nrun_id=7\n', True))

    def test_without_page_build_github_is_not_asked(self):
        self.assertEqual(self.find({}, None), ('', False))

    def test_no_answer_from_github_is_refused(self):
        for get in (mock.Mock(side_effect=ReleaseError('GITHUB_HTTP_403')), mock.Mock(return_value={})):
            with self.assertRaisesRegex(SystemExit, 'Refused: GitHub did not say.*take "page_build" out'):
                self.find({'page_build': HELD}, get)


class Compare(unittest.TestCase):
    def setUp(self):
        folder = tempfile.TemporaryDirectory()
        self.addCleanup(folder.cleanup)
        self.live, self.built = pathlib.Path(folder.name) / 'live', pathlib.Path(folder.name) / 'built'
        for place in (self.live, self.built):
            place.mkdir()
            for app in PORTALS:
                self.archive(place, app)
        self.archive(self.live, 'public', {'index.html': 'old'})
        self.archive(self.built, 'public', {'index.html': 'new'})
        self.record()

    def archive(self, place, app, files=None):
        with zipfile.ZipFile(place / (app + '.zip'), 'w') as archive:
            for name, text in (files or {'index.html': app, 'assets/a.js': app}).items():
                # Archives of the same files are never the same bytes: each member carries the time it was built.
                archive.writestr(zipfile.ZipInfo(name, (2026, 12, 28 if place == self.live else 29, 0, 0, 0)), text)

    def record(self, **change):
        entries = [{'app': app, 'sha256': digest(self.live / (app + '.zip')), 'files': archive_files(self.live / (app + '.zip'))}
                   for app in PORTALS]
        (self.live / 'manifest.json').write_text(json.dumps(
            {'environment': 'production', 'source_commit': HELD, 'entries': entries, **change}))

    def compare(self, config=None):
        with mock.patch.object(held_pages, 'read_config', return_value={'page_build': HELD} if config is None else config), \
                mock.patch('builtins.print'):
            held_pages.main(['compare', str(self.live), str(self.built)], {})

    def refused(self, words):
        with self.assertRaisesRegex(SystemExit, 'Refused: .*' + words + '.*take "page_build" out'): self.compare()

    def test_the_same_files_pass_whatever_the_public_website_has(self):
        self.compare()

    def test_every_difference_in_any_portal_archive_is_refused(self):
        for app in PORTALS:
            for files, name in (({'index.html': app, 'assets/a.js': 'changed'}, 'assets/a.js'),
                                ({'index.html': app}, 'assets/a.js'),
                                ({'index.html': app, 'assets/a.js': app, 'extra.txt': ''}, 'extra.txt')):
                with self.subTest(app=app, files=files):
                    self.archive(self.built, app, files)
                    self.refused(app + '/' + name)
            self.archive(self.built, app)

    def test_missing_or_other_live_archives_are_refused(self):
        self.record(source_commit='e' * 40)
        self.refused('not the ones of')
        self.record()
        self.archive(self.live, 'lab', {'index.html': 'other'})
        self.refused('lab archive is not the one its release recorded')
        (self.live / 'lab.zip').write_bytes(b'not a zip')
        self.refused('could not be read')
        shutil.rmtree(self.live)
        self.refused('could not be read')

    def test_without_page_build_nothing_is_compared(self):
        shutil.rmtree(self.live)
        self.compare({})


class Workflow(unittest.TestCase):
    def setUp(self):
        self.text = (ROOT / '.github/workflows/production-frontends.yml').read_text(encoding='utf-8')
        self.build = self.text[self.text.index('\n  build:\n'):self.text.index('\n  test:\n')]
        self.steps = self.build.split('\n      - ')[1:]

    def step(self, words):
        found = [i for i, step in enumerate(self.steps) if words in step]
        self.assertEqual(len(found), 1, words)
        return found[0]

    def test_the_build_job_finds_builds_downloads_and_compares_before_anything_is_handed_on(self):
        order = [self.step(words) for words in ('held_pages.py find', 'npm run build:production', 'actions/download-artifact@',
                                                'held_pages.py compare', 'deploy-production-workers.py candidate')]
        self.assertEqual(order, sorted(order))
        self.assertLess(order[3], self.step('name: production-frontends-${{ github.sha }}'))

    def test_the_comparison_always_runs_and_only_the_download_waits_for_a_run(self):
        self.assertNotIn('if:', self.steps[self.step('held_pages.py find')])
        self.assertNotIn('if:', self.steps[self.step('held_pages.py compare')])
        download = self.steps[self.step('actions/download-artifact@')]
        self.assertIn("if: steps.held.outputs.run_id != ''", download)
        self.assertIn('run-id: ${{ steps.held.outputs.run_id }}', download)
        self.assertNotIn('continue-on-error', self.build)

    def test_the_build_job_may_only_read_and_every_download_uses_the_same_action(self):
        rights = self.build[self.build.index('    permissions:\n'):self.build.index('    outputs:\n')]
        self.assertEqual([line.split('#')[0].strip() for line in rights.strip().split('\n')],
                         ['permissions:', 'contents: read', 'actions: read'])
        used = {line.split('@')[1].split()[0] for line in self.text.split('\n') if 'uses: actions/download-artifact@' in line}
        self.assertEqual(len(used), 1)


if __name__ == '__main__':
    unittest.main()
