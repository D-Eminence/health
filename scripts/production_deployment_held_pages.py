"""Keep the portal pages of a production release exactly as they are live, while the public website changes.

config/production.json may name "page_build": the whole 40-character commit the live portal pages were built from.
Every portal page carries the first 12 characters of a commit as its number (error reports are tagged with it), so
without this each release changes every portal page. With it, the seven portal sites are built with that commit's
number; the public website, the manifest, the candidate and the deployment keep the release's own commit.

Two checks make sure that the number never says something untrue. Both do nothing, and need no network, in a release
without "page_build":

- check_held_pages, called by build-staging.py before anything is built: everything that goes into a portal page must
  be the same as in that commit. GitHub's checkout has no history, so that one commit is fetched by its full name.
- the "find" and "compare" steps of production-frontends.yml's build job: every file of the seven portal archives must
  be the same as in the archives that commit's own release put live. GitHub keeps those for 14 days; after that a
  release with "page_build" is refused, never let through unchecked.

Whatever can't be checked is refused, with what to do: take "page_build" out, and the portal pages get the release's
own number again.
"""
import json
import os
import pathlib
import subprocess
import sys
import tempfile
import zipfile

from staging_release import PRODUCTION_HOSTS, ROOT, archive_files, digest, validate_config

CONFIG_PATH = 'config/production.json'
PORTAL_APPS = tuple(app for app in PRODUCTION_HOSTS if app != 'public')
TAKE_OUT = ('To release, take "page_build" out of ' + CONFIG_PATH
            + ': the portal pages are then built with the release\'s own number.')
# What no portal build reads. Any other path counts as part of the portal pages, a new one at the root included.
# config/production.json is compared by its settings, and the scripts by the settings they give each portal app.
OTHER_FOLDERS = ('.github/', 'apps/public-web/', 'config/', 'dev/', 'docs/', 'infra/', 'scripts/', 'security/')
OTHER_FILES = frozenset({'.env.example', 'BACKEND-NEEDS.md', 'PLAN.md', 'README.md', 'eslint.config.js',
                         'vitest.config.ts', 'vitest.setup.ts'})
# What the portal pages take from the public website's folder: its two logos, and the package file beside them that the
# bundler reads. A test looks for any other.
SHARED_FILES = frozenset({'apps/public-web/package.json', 'apps/public-web/public/brand/logo.png',
                          'apps/public-web/public/brand/logo-icon.png'})
# Runs in a process of its own: that commit's own scripts say which settings its portal apps were built with.
SETTINGS_PROGRAM = '''
import importlib.util, json, pathlib, sys
scripts = pathlib.Path(sys.argv[1])
sys.path.insert(0, str(scripts))
spec = importlib.util.spec_from_file_location('frontend_build', scripts / 'build-staging.py')
build = importlib.util.module_from_spec(spec)
spec.loader.exec_module(build)
asked = json.load(sys.stdin)
print(json.dumps({app: build.app_environment(asked['config'], 'production', app, host, asked['source'], {})
                  for app, host in asked['hosts'].items()}))
'''


class HeldPagesError(RuntimeError):
    pass


def refuse(reason):
    raise HeldPagesError(reason + ' ' + TAKE_OUT)


def some(names):
    names = sorted(names)
    return ', '.join(names[:10]) + (' and ' + str(len(names) - 10) + ' more' if len(names) > 10 else '')


def is_page_input(path):
    return path in SHARED_FILES or (not path.startswith(OTHER_FOLDERS) and path not in OTHER_FILES)


def git(root, *args):
    return subprocess.run(['git', '-c', 'safe.directory=' + pathlib.Path(root).as_posix(), '-C', str(root), *args],
                          check=True, capture_output=True, timeout=120).stdout


def bring_commit(root, commit):
    """Have the commit here: GitHub's checkout holds only the released one."""
    try:
        git(root, 'cat-file', '-e', commit + '^{commit}')
        return
    except (OSError, subprocess.SubprocessError):
        pass
    try:
        git(root, 'fetch', '--no-tags', '--depth=1', 'origin', commit)
        git(root, 'cat-file', '-e', commit + '^{commit}')
    except (OSError, subprocess.SubprocessError):
        refuse('"page_build" names ' + commit + ', and that commit could not be fetched, so nothing shows that the '
               'portal pages are still the same. If GitHub did not answer, run this again.')


def settings_of(root, commit, config, hosts):
    """What that commit's own scripts gave each portal app, from its own configuration."""
    with tempfile.TemporaryDirectory() as folder:
        scripts = pathlib.Path(folder) / 'scripts'
        scripts.mkdir()
        for name in git(root, 'ls-tree', '-z', '--name-only', commit, 'scripts/').decode().split('\0'):
            if name.endswith('.py'):
                (scripts / pathlib.PurePosixPath(name).name).write_bytes(git(root, 'show', commit + ':' + name))
        answer = subprocess.run([sys.executable, '-I', '-B', '-c', SETTINGS_PROGRAM, str(scripts)], check=True,
                                input=json.dumps({'config': config, 'source': commit, 'hosts': hosts}).encode(),
                                capture_output=True, timeout=60, cwd=folder,
                                env={k: v for k, v in os.environ.items() if k in ('PATH', 'SYSTEMROOT')})
    return json.loads(answer.stdout)


def check_held_pages(root, config, source, app_environment):
    """Refuse a held number unless everything that goes into a portal page is as in the commit it names."""
    held = config.get('page_build')
    if held is None:
        return
    bring_commit(root, held)
    try:
        changed = git(root, 'diff', '-z', '--no-renames', '--name-only', held, source).decode().split('\0')
        before = json.loads(git(root, 'show', held + ':' + CONFIG_PATH))
    except (OSError, subprocess.SubprocessError, ValueError):
        refuse('This release could not be compared with ' + held + ', which "page_build" names.')
    pages = [path for path in changed if path and is_page_input(path)]
    if pages:
        refuse('The portal pages are not the ones of ' + held + ' any more, which "page_build" names. Changed since: '
               + some(pages) + '.')
    fields = {name for name in set(before) | set(config) if name != 'page_build'
              and (name in before, before.get(name)) != (name in config, config.get(name))}
    if fields:
        refuse(CONFIG_PATH + ' is not the one of ' + held + ' any more, which "page_build" names. Changed since: '
               + some(fields) + '.')
    hosts = {app: config['hosts'][app] for app in PORTAL_APPS}
    try:
        then = settings_of(root, held, before, hosts)
    except (OSError, subprocess.SubprocessError, ValueError):
        refuse('The settings that the portal pages of ' + held + ' were built with could not be read.')
    now = {app: app_environment(config, 'production', app, host, source, {}) for app, host in hosts.items()}
    names = {app + ' ' + name for app in PORTAL_APPS for name in set(then[app]) | set(now[app])
             if then[app].get(name) != now[app].get(name)}
    if names:
        refuse('The portal pages would be built with other settings than those of ' + held
               + ', which "page_build" names: ' + some(names) + '.')
    print(json.dumps({'portal_pages_held_at': held}), flush=True)


def read_config():
    config = json.loads((ROOT / CONFIG_PATH).read_text(encoding='utf-8'))
    validate_config(config, 'production')
    return config


def released_run(get, held, repository_id):
    """The newest run on main that put this commit live, if GitHub still has its archives. get(path) reads the API."""
    from production_deployment_test_reuse import matching_run
    name = 'production-frontends-' + held
    listing = get('actions/artifacts?per_page=100&name=' + name)
    artifacts = listing['artifacts']
    if listing['total_count'] != len(artifacts):
        refuse('GitHub lists more archives of ' + held + ' than can be checked.')
    # A pull request's run can't stand in for the release: only a run of this workflow on main whose deploy succeeded.
    released = {}
    for artifact in artifacts:
        origin = artifact.get('workflow_run') or {}
        if artifact.get('name') == name and origin.get('head_sha') == held and origin.get('head_branch') == 'main':
            released.setdefault(origin['id'], []).append(artifact)
    for run_id in sorted(released, reverse=True):
        if not matching_run(get('actions/runs/' + str(run_id)), held, repository_id):
            continue
        jobs = get('actions/runs/' + str(run_id) + '/jobs?filter=latest&per_page=100')['jobs']
        if [job.get('conclusion') for job in jobs if job.get('name') == 'deploy'] != ['success']:
            continue
        if any(artifact.get('expired') is not False for artifact in released[run_id]):
            break
        return run_id
    refuse('GitHub has no archives of a live release of ' + held + ', which "page_build" names (it keeps them for 14 '
           'days), so nothing shows that the portal pages are still the same.')


def find(env):
    """For the workflow: the run whose archives this release's portal pages are compared with."""
    held = read_config().get('page_build')
    if held is None:
        print('No "page_build": the portal pages carry this release\'s own number, and there is nothing to compare.')
        return
    from production_deployment_core import GitHub, ReleaseError
    try:
        run_id = released_run(GitHub(env['GITHUB_REPOSITORY']).get, held, env['GITHUB_REPOSITORY_ID'])
    except (ReleaseError, KeyError, TypeError, AttributeError) as error:
        refuse('GitHub did not say which run released ' + held + ' (' + (str(error) or type(error).__name__)
               + '). Run this again.')
    print(json.dumps({'page_build': held, 'released_by_run': run_id}), flush=True)
    with open(env['GITHUB_OUTPUT'], 'a', encoding='utf-8') as output:
        output.write('page_build=' + held + '\nrun_id=' + str(run_id) + '\n')


def compare(live, built):
    """Every file of the seven portal archives is the same as in the live release's own archives."""
    held = read_config().get('page_build')
    if held is None:
        print('No "page_build": the portal pages carry this release\'s own number, and there is nothing to compare.')
        return
    live, built = pathlib.Path(live), pathlib.Path(built)
    try:
        manifest = json.loads((live / 'manifest.json').read_text(encoding='utf-8'))
        recorded = {entry['app']: entry for entry in manifest['entries']}
        if manifest['environment'] != 'production' or manifest['source_commit'] != held:
            refuse('The downloaded archives are not the ones of ' + held + ', which "page_build" names.')
        before = {}
        for app in PORTAL_APPS:
            archive = live / (app + '.zip')
            before[app] = archive_files(archive)
            if digest(archive) != recorded[app]['sha256'] or before[app] != recorded[app]['files']:
                refuse('The downloaded ' + app + ' archive is not the one its release recorded.')
    except (OSError, ValueError, KeyError, TypeError, zipfile.BadZipFile) as error:
        refuse('The archives of the live release could not be read (' + type(error).__name__ + '), so nothing shows '
               'that the portal pages are still the same.')
    different, files = [], 0
    for app in PORTAL_APPS:
        after = archive_files(built / (app + '.zip'))
        files += len(after)
        different += [app + '/' + name for name in set(before[app]) | set(after)
                      if before[app].get(name) != after.get(name)]
    if different:
        refuse(str(len(different)) + ' portal file(s) differ from the live release of ' + held
               + ', which "page_build" names: ' + some(different) + '.')
    print(json.dumps({'portal_pages_same_as': held, 'apps': len(PORTAL_APPS), 'files': files}), flush=True)


def main(args, env):
    try:
        if args == ['find']:
            find(env)
        elif len(args) == 3 and args[0] == 'compare':
            compare(args[1], args[2])
        else:
            raise SystemExit('Use: find, or compare <the live release\'s archives> <the built archives>')
    except HeldPagesError as error:
        raise SystemExit('Refused: ' + str(error)) from None


if __name__ == '__main__':
    main(sys.argv[1:], os.environ)
