import contextlib
import copy
import importlib.util
import http.client
import io
import json
import os
import pathlib
import tempfile
import unittest
from io import BytesIO
from unittest.mock import patch
import production_deployment_core as c
from test_production_deployment_core import ctx, index

spec=importlib.util.spec_from_file_location('workers',pathlib.Path(__file__).with_name('deploy-production-workers.py'))
w=importlib.util.module_from_spec(spec); spec.loader.exec_module(w)
spec=importlib.util.spec_from_file_location('prepare_workers',pathlib.Path(__file__).with_name('prepare-staging-workers.py'))
prepare=importlib.util.module_from_spec(spec); spec.loader.exec_module(prepare)


def landing_page(app):
    """A site's front page as its new version serves a stranger: the public site's page, with this site's address."""
    address = 'https://healthidentitydirectory.com/patients' if app == 'web' else 'https://' + w.HOSTS[app] + '/'
    return b'<html><head><title>Landing</title><link rel="canonical" href="' + address.encode() \
        + b'"></head><body><a href="https://healthidentitydirectory.com/pricing">Pricing</a></body></html>'


# Every answer at a front page that depends on a sign-in: never stored, varies with the cookie, with the page headers.
FRONT_HEADERS = {'x-content-type-options': 'nosniff', 'x-frame-options': 'DENY', 'cache-control': 'private, no-store',
                 'vary': 'Cookie'}
PAGE_HEADERS = {'x-content-type-options': 'nosniff', 'x-frame-options': 'DENY'}


def workspace_redirect(request, app, headers=None):
    """A product site's front page for someone signed in: its workspace's entrance."""
    workspace = {'location': 'https://' + w.HOSTS[app] + '/provider'}
    raise w.urllib.error.HTTPError(request.full_url, 302, 'Found', dict(workspace, **(headers or FRONT_HEADERS)), None)


class WorkerTests(unittest.TestCase):
    def test_health_checks_use_canonical_portal_paths_without_redirects(self):
        html = b'<html><script src="/entry.js"></script></html>'
        script = b'console.log("release")'
        for app in w.HOSTS:
            with self.subTest(app=app):
                paths = []
                deep_link = 'about' if app == 'public' else 'admin/sign-in' if app == 'admin' else 'sign-in'
                landing = app in w.LANDING_APPS
                # A front page that depends on a sign-in: the portal's is read for a stranger, then its index.html at
                # its front page for someone signed in; a product site's index.html is read at its staff sign-in, then
                # its front page for a stranger and for someone signed in. The cookie is only ever sent to "/".
                expected = {'web': [('', False), ('', True), ('entry.js', False), (deep_link, False)]}.get(app,
                    [('provider/sign-in', False), ('entry.js', False), (deep_link, False), ('', False), ('', True)]
                    if landing else [('', False), ('entry.js', False), (deep_link, False)])
                def open_request(request, timeout):
                    path = request.full_url.split(w.HOSTS[app] + '/', 1)[1]
                    cookie = request.get_header('Cookie')
                    self.assertIn(cookie, (None, 'hid_access_csrf=release-check'))
                    paths.append((path, cookie is not None))
                    if landing and app != 'web' and path == '' and cookie: workspace_redirect(request, app)
                    front = landing and path == ''
                    response = BytesIO(script if path == 'entry.js' else landing_page(app) if front and not cookie else html)
                    response.status = 200
                    response.headers = FRONT_HEADERS if front else PAGE_HEADERS
                    return response
                opener = unittest.mock.Mock()
                opener.open.side_effect = open_request
                entry = {'files': {'index.html': c.sha(html), 'about.html': c.sha(html), 'entry.js': c.sha(script)}}
                with patch.object(w.urllib.request, 'build_opener', return_value=opener) as build:
                    checks = w.verify_assets(app, entry)
                    self.assertTrue(checks['deep_link_verified'])
                    self.assertEqual(checks.get('landing_page_verified', False), landing)
                    self.assertEqual(checks.get('signed_in_front_page_verified', False), landing)
                    self.assertIsNone(build.call_args.args[0].redirect_request(None))
                self.assertEqual(paths, expected)

    def test_product_sites_and_the_portal_and_only_they_bind_the_public_site(self):
        self.assertEqual(set(w.LANDING_APPS), set(prepare.LANDING_APPS))
        self.assertEqual(set(w.LANDING_APPS), {'ehr', 'lab', 'pharmacy', 'ocr', 'outreach', 'web'})
        self.assertEqual(w.LANDING_CANONICAL['web'], 'https://healthidentitydirectory.com/patients')
        self.assertEqual(w.LANDING_CANONICAL['lab'], 'https://lab.healthidentitydirectory.com/')
        assets = pathlib.Path('assets')
        for app, host in w.HOSTS.items():
            with self.subTest(app=app):
                config = prepare.worker_config(app, host, 'production', assets, 'https://api.healthidentitydirectory.com')
                # Exactly what the release controller uploads.
                w.validate_config(config, app, assets)
                if app in w.LANDING_APPS:
                    self.assertEqual(config['services'], [{'binding': 'PUBLIC_SITE', 'service': 'hid-public-production'}])
                    without = {key: value for key, value in config.items() if key != 'services'}
                    with self.assertRaisesRegex(c.ReleaseError, 'CONFIGURATION'): w.validate_config(without, app, assets)
                    elsewhere = dict(config, services=[{'binding': 'PUBLIC_SITE', 'service': 'hid-public-staging'}])
                    with self.assertRaisesRegex(c.ReleaseError, 'CONFIGURATION'): w.validate_config(elsewhere, app, assets)
                else:
                    self.assertNotIn('services', config)
                    bound = dict(config, services=[{'binding': 'PUBLIC_SITE', 'service': 'hid-public-production'}])
                    with self.assertRaisesRegex(c.ReleaseError, 'CONFIGURATION'): w.validate_config(bound, app, assets)
        # Staging binds its own public site.
        staging = prepare.worker_config('lab', 'lab.staging.healthidentitydirectory.com', 'staging', assets,
                                        'https://api.staging.healthidentitydirectory.com')
        self.assertEqual(staging['services'], [{'binding': 'PUBLIC_SITE', 'service': 'hid-public-staging'}])
        self.assertNotIn('services', prepare.worker_config('public', 'www.staging.healthidentitydirectory.com', 'staging',
                                                           assets, 'https://api.staging.healthidentitydirectory.com'))
        portal = prepare.worker_config('web', 'staging.healthidentitydirectory.com', 'staging', assets,
                                       'https://api.staging.healthidentitydirectory.com')
        self.assertEqual(portal['services'], [{'binding': 'PUBLIC_SITE', 'service': 'hid-public-staging'}])

    def test_a_restored_version_is_checked_as_its_release_recorded_it(self):
        # A rollback restores a release from before the landing pages: its product sites answered their index.html at
        # the front page, as its receipt (no landing_page_verified) says, and are checked so. One with the landing page
        # alone (no signed_in_front_page_verified) is checked for its landing page only.
        calls = []
        with patch.object(w, 'verify_live_assets',
                          side_effect=lambda app, entry, landing, signed_in: calls.append((app, landing, signed_in)) or {}):
            w.verify_assets('lab', {}, landing=False)
            w.verify_assets('lab', {}, landing=True)
            w.verify_assets('lab', {}, landing=True, signed_in=False)
            w.verify_assets('lab', {}, landing=False, signed_in=True)
            w.verify_assets('lab', {})
            w.verify_assets('web', {})
            w.verify_assets('web', {}, landing=False)
            w.verify_assets('admin', {})
        self.assertEqual(calls, [('lab', False, False), ('lab', True, True), ('lab', True, False), ('lab', False, False),
                                 ('lab', True, True), ('web', True, True), ('web', False, False), ('admin', False, False)])
        # Each receipt as its release wrote it: before the landing pages, with the landing page alone, with both.
        self.assertEqual(w.recorded_front_page({'entry_assets_verified': 1, 'deep_link_verified': True}),
                         {'landing': False, 'signed_in': False})
        self.assertEqual(w.recorded_front_page({'deep_link_verified': True, 'landing_page_verified': True}),
                         {'landing': True, 'signed_in': False})
        self.assertEqual(w.recorded_front_page({'landing_page_verified': True, 'signed_in_front_page_verified': True}),
                         {'landing': True, 'signed_in': True})
        source = pathlib.Path(w.__file__).read_text()
        self.assertIn('verify_assets(app,{"files":archive_files(path)},**recorded_front_page(after[app].get("checks",{})))', source)

    def test_a_rollback_to_a_release_with_the_landing_page_alone_passes(self):
        # Such a release's front page is the landing page for anyone, signed in or not, with plain page headers.
        first_round = (landing_page('lab'), 200, PAGE_HEADERS)
        recorded = w.recorded_front_page({'deep_link_verified': True, 'landing_page_verified': True})
        result, clock = self.propagation('lab', {'': [first_round] * 1000, ('', True): [first_round] * 1000}, **recorded)
        self.assertEqual((result['landing_page_verified'], clock['sleeps']), (True, []))
        # It is recorded as it was then, so a later rollback to it checks the same.
        self.assertNotIn('signed_in_front_page_verified', result)
        # The release that recorded both is checked for both: the same answers never pass for it.
        result, clock = self.propagation('lab', {'': [first_round] * 1000, ('', True): [first_round] * 1000},
                                         **w.recorded_front_page({'landing_page_verified': True,
                                                                  'signed_in_front_page_verified': True}))
        self.assertEqual(str(result), 'FRONT_PAGE_CACHE_HEADERS_DIFFER')

    def propagation(self, app, answers, landing=None, signed_in=None):
        """Runs verify_assets against an edge that answers each path from its queue first, on a fake clock."""
        html, script = b'<html><script src="/entry.js"></script></html>', b'console.log("release")'
        entry = {'files': {'index.html': c.sha(html), 'about.html': c.sha(html), 'entry.js': c.sha(script)}}
        # The front page as this version serves it; a rollback's (landing=False) is the index.html, for anyone.
        front = app in w.LANDING_APPS if landing is None else landing
        released = {'': landing_page(app) if front else html, 'entry.js': script, 'about': html,
                    'admin/sign-in': html, 'sign-in': html, 'provider/sign-in': html, ('', True): html}
        clock = {'now': 1000.0, 'sleeps': [], 'requests': 0, 'printed': []}
        def open_request(request, timeout):
            path = request.full_url.split(w.HOSTS[app] + '/', 1)[1]
            # The front page for someone signed in is queued as ('', True).
            key = ('', True) if path == '' and request.get_header('Cookie') else path
            clock['requests'] += 1
            queued = answers.get(key)
            # The new version sends someone signed in on a product site to its workspace; the portal answers its page.
            released_status = 'workspace' if front and key == ('', True) and app != 'web' else 200
            body, status, headers = queued.pop(0) if queued else (released[key], released_status, None)
            if status == 'workspace': workspace_redirect(request, app, headers)
            if status == 'unreachable': raise w.urllib.error.URLError('connection reset')
            # Met after the request was sent: urllib passes these on unwrapped.
            if status == 'timeout': raise TimeoutError('timed out')
            if status == 'reset': raise http.client.RemoteDisconnected('Remote end closed connection')
            if status != 200 and status != 'cut': raise w.urllib.error.HTTPError(request.full_url, status, 'Refused', {}, None)
            response = BytesIO(body)
            if status == 'cut': response.read = lambda *_: (_ for _ in ()).throw(http.client.IncompleteRead(b'', 10))
            response.status = 200
            response.headers = headers or (FRONT_HEADERS if front and path == '' else PAGE_HEADERS)
            return response
        def sleep(seconds):
            clock['sleeps'].append(seconds); clock['now'] += seconds
        opener = unittest.mock.Mock()
        opener.open.side_effect = open_request
        with patch.object(w.urllib.request, 'build_opener', return_value=opener), \
             patch.object(w.time, 'monotonic', side_effect=lambda: clock['now']), \
             patch.object(w.time, 'sleep', side_effect=sleep), \
             patch.object(w, 'print', create=True, side_effect=lambda line, **_: clock['printed'].append(json.loads(line))):
            try: return w.verify_assets(app, entry, landing=landing, signed_in=signed_in), clock
            except c.ReleaseError as error: return error, clock

    def test_health_checks_wait_until_the_edge_serves_the_new_version(self):
        previous = (b'<html><script src="/previous.js"></script></html>', 200, None)
        result, clock = self.propagation('admin', {'': [previous, previous]})
        self.assertTrue(result['deep_link_verified'])
        self.assertEqual(clock['sleeps'], [w.PROPAGATION_RETRY_SECONDS] * 2)
        # The previous public version has no new chunk yet (404), then serves the release.
        result, clock = self.propagation('public', {'entry.js': [(b'', 404, None)]})
        self.assertTrue(result['deep_link_verified'])
        self.assertEqual(clock['sleeps'], [w.PROPAGATION_RETRY_SECONDS])
        # A single-page portal answers an unknown asset with its old index.html.
        result, clock = self.propagation('ehr', {'entry.js': [(b'<html>previous</html>', 200, None)]})
        self.assertTrue(result['deep_link_verified'])
        # A deep link still on the previous version, and a host the runner briefly cannot reach.
        result, clock = self.propagation('pharmacy', {'sign-in': [previous], 'provider/sign-in': [(b'', 'unreachable', None)]})
        self.assertTrue(result['deep_link_verified'])
        self.assertEqual([line['waiting_for_edge'] for line in clock['printed']],
                         ['WORKER_ASSET_UNREACHABLE', 'WORKER_DEEP_LINK_DIFFERS'])
        # A product site's front page still the previous version's index.html, then its landing page.
        result, clock = self.propagation('lab', {'': [previous, previous]})
        self.assertTrue(result['landing_page_verified'])
        self.assertEqual([line['waiting_for_edge'] for line in clock['printed']], ['LANDING_PAGE_NOT_YET_SERVED'] * 2)
        # A previous version that already had the landing page, but not yet its private headers: waited out too.
        result, clock = self.propagation('lab', {'': [(landing_page('lab'), 200, PAGE_HEADERS)] * 2})
        self.assertTrue(result['landing_page_verified'])
        self.assertEqual([line['waiting_for_edge'] for line in clock['printed']], ['FRONT_PAGE_CACHE_HEADERS_DIFFER'] * 2)

    def test_a_front_page_that_is_not_this_sites_landing_page_never_passes(self):
        previous = (b'<html><script src="/previous.js"></script></html>', 200, None)
        another = (landing_page('ehr'), 200, None)
        for answer in [previous, another]:
            with self.subTest(answer=answer[0][:30]):
                result, clock = self.propagation('lab', {'': [answer] * 1000})
                self.assertEqual(str(result), 'LANDING_PAGE_NOT_YET_SERVED')
                self.assertEqual(sum(clock['sleeps']), w.PROPAGATION_SECONDS)
        # The plain page a product site answers without its public-site binding is a 503: it fails at once.
        result, clock = self.propagation('lab', {'': [(b'', 503, None)] * 1000})
        self.assertEqual(str(result), 'WORKER_ASSET_REQUEST_FAILED')
        self.assertEqual(clock['sleeps'], [])

    def test_the_portal_front_page_is_checked_for_a_signed_in_patient_and_for_a_stranger(self):
        previous = (b'<html><script src="/previous.js"></script></html>', 200, PAGE_HEADERS)
        # Until the edge serves this version, a stranger's "/" is the previous index.html, and a signed-in patient's too.
        result, clock = self.propagation('web', {('', True): [previous, previous], '': [previous]})
        self.assertTrue(result['landing_page_verified'])
        self.assertEqual([line['waiting_for_edge'] for line in clock['printed'] if 'waiting_for_edge' in line],
                         ['LANDING_PAGE_NOT_YET_SERVED', 'LIVE_HTML_BYTES_DIFFER', 'LIVE_HTML_BYTES_DIFFER'])
        # The portal's build unchanged since the previous version: that version answers a signed-in patient this same
        # index.html, with its plain page headers, while the edge still serves it here and there. Waited out.
        html = b'<html><script src="/entry.js"></script></html>'
        unchanged = (html, 200, PAGE_HEADERS)
        result, clock = self.propagation('web', {('', True): [unchanged, unchanged]})
        self.assertTrue(result['landing_page_verified'])
        self.assertEqual([line['waiting_for_edge'] for line in clock['printed'] if 'waiting_for_edge' in line],
                         ['FRONT_PAGE_CACHE_HEADERS_DIFFER'] * 2)
        self.assertEqual(clock['sleeps'], [w.PROPAGATION_RETRY_SECONDS] * 2)
        # A stranger's "/" that is not the patient page with its own canonical address never passes.
        for answer in [previous, (landing_page('lab'), 200, FRONT_HEADERS)]:
            result, clock = self.propagation('web', {'': [answer] * 1000})
            self.assertEqual(str(result), 'LANDING_PAGE_NOT_YET_SERVED')
            self.assertEqual(sum(clock['sleeps']), w.PROPAGATION_SECONDS)
        # Neither may be stored or shared: a front page still without its private headers when the wait is over fails.
        for key, answer in [(('', True), (html, 200, PAGE_HEADERS)), ('', (landing_page('web'), 200, PAGE_HEADERS)),
                            ('', (landing_page('web'), 200, dict(PAGE_HEADERS, **{'cache-control': 'no-store'})))]:
            with self.subTest(key=key, headers=answer[2]):
                result, clock = self.propagation('web', {key: [answer] * 1000})
                self.assertEqual(str(result), 'FRONT_PAGE_CACHE_HEADERS_DIFFER')
                self.assertEqual(sum(clock['sleeps']), w.PROPAGATION_SECONDS)
        # A rollback to a release from before this change checks "/" as it was then: the portal, for anyone.
        # (A front page asked for with the cookie would fail here: it is never asked for.)
        result, clock = self.propagation('web', {'': [(html, 200, PAGE_HEADERS)], ('', True): [(b'', 500, None)]},
                                         landing=False)
        self.assertNotIn('landing_page_verified', result)
        self.assertTrue(result['deep_link_verified'])

    def test_a_product_front_page_sends_someone_signed_in_to_the_workspace(self):
        previous = (b'<html><script src="/previous.js"></script></html>', 200, FRONT_HEADERS)
        # The previous version answers its index.html: waited out, then this version's redirect passes.
        result, clock = self.propagation('lab', {('', True): [previous, previous]})
        self.assertTrue(result['landing_page_verified'])
        self.assertEqual([line['waiting_for_edge'] for line in clock['printed']], ['SIGNED_IN_FRONT_PAGE_NOT_YET_SERVED'] * 2)
        self.assertIn('SIGNED_IN_FRONT_PAGE_NOT_YET_SERVED', w.PROPAGATION_CODES)
        # A redirect elsewhere fails at once; one that could be stored or shared, once the wait is over.
        elsewhere = dict(FRONT_HEADERS, location='https://lab.healthidentitydirectory.com/provider/sign-in')
        for headers, code, waited in [(elsewhere, 'SIGNED_IN_FRONT_PAGE_DIFFERS', 0),
                                      (PAGE_HEADERS, 'FRONT_PAGE_CACHE_HEADERS_DIFFER', w.PROPAGATION_SECONDS),
                                      (dict(FRONT_HEADERS, vary='Accept-Encoding'), 'FRONT_PAGE_CACHE_HEADERS_DIFFER',
                                       w.PROPAGATION_SECONDS),
                                      (dict(FRONT_HEADERS, **{'x-frame-options': 'SAMEORIGIN'}), 'WORKER_ASSET_REQUEST_FAILED', 0)]:
            with self.subTest(code=code, headers=headers):
                result, clock = self.propagation('lab', {('', True): [(b'', 'workspace', headers)] * 1000})
                self.assertEqual(str(result), code)
                self.assertEqual(sum(clock['sleeps']), waited)
        # A stranger's landing page that could be stored fails too, once the wait is over.
        result, clock = self.propagation('lab', {'': [(landing_page('lab'), 200, PAGE_HEADERS)] * 1000})
        self.assertEqual(str(result), 'FRONT_PAGE_CACHE_HEADERS_DIFFER')
        self.assertEqual(sum(clock['sleeps']), w.PROPAGATION_SECONDS)
        self.assertNotIn('SIGNED_IN_FRONT_PAGE_DIFFERS', w.PROPAGATION_CODES)

    def test_a_timeout_reset_or_cut_off_answer_from_the_edge_is_waited_out(self):
        for status in ['timeout', 'reset', 'cut']:
            for path in ['', 'entry.js', 'sign-in']:
                with self.subTest(status=status, path=path):
                    result, clock = self.propagation('web', {path: [(b'', status, None)] * 2})
                    self.assertTrue(result['deep_link_verified'])
                    self.assertEqual(clock['sleeps'], [w.PROPAGATION_RETRY_SECONDS] * 2)
                    self.assertEqual([line['waiting_for_edge'] for line in clock['printed']], ['WORKER_ASSET_UNREACHABLE'] * 2)
        # Still bounded: an edge that never answers fails once the propagation window is spent.
        result, clock = self.propagation('web', {'': [(b'', 'timeout', None)] * 1000})
        self.assertEqual(str(result), 'WORKER_ASSET_UNREACHABLE')
        self.assertEqual(sum(clock['sleeps']), w.PROPAGATION_SECONDS)

    def test_a_failed_html_check_says_what_the_edge_served(self):
        previous = b'<html><script src="/previous.js"></script></html>'
        result, clock = self.propagation('admin', {'': [(previous, 200, None)]})
        self.assertTrue(result['deep_link_verified'])
        self.assertEqual(clock['printed'][0], {'app': 'admin', 'live_html_sha256': c.sha(previous),
                                               'live_html_bytes': len(previous), 'analytics_beacon': False})
        self.assertEqual(clock['printed'][1]['waiting_for_edge'], 'LIVE_HTML_BYTES_DIFFER')

    def test_statuses_the_previous_version_never_gives_fail_at_once(self):
        for path, status in [('', 404), ('', 421), ('', 500), ('', 502), ('', 308), ('sign-in', 404),
                             ('entry.js', 403), ('entry.js', 500), ('entry.js', 502), ('entry.js', 301)]:
            with self.subTest(path=path, status=status):
                result, clock = self.propagation('web', {path: [(b'', status, None)] * 1000})
                self.assertEqual(str(result), 'WORKER_ASSET_REQUEST_FAILED')
                self.assertEqual(clock['sleeps'], [])

    def test_html_that_never_matches_still_fails_after_propagation(self):
        previous = (b'<html><script src="/previous.js"></script></html>', 200, None)
        result, clock = self.propagation('admin', {'': [previous] * 1000})
        self.assertIsInstance(result, c.ReleaseError)
        self.assertEqual(str(result), 'LIVE_HTML_BYTES_DIFFER')
        self.assertEqual(sum(clock['sleeps']), w.PROPAGATION_SECONDS)
        self.assertLessEqual(w.PROPAGATION_SECONDS, 120)

    def test_header_and_size_failures_are_not_retried(self):
        unsafe = (b'<html><script src="/entry.js"></script></html>', 200, {'x-content-type-options': 'nosniff'})
        result, clock = self.propagation('lab', {'provider/sign-in': [unsafe] * 1000})
        self.assertEqual(str(result), 'WORKER_HEADERS_OR_STATUS_DIFFER')
        self.assertEqual((clock['sleeps'], clock['requests']), ([], 1))
        # The landing page without the page headers fails as at once, after the three checks before it.
        result, clock = self.propagation('lab', {'': [(landing_page('lab'), 200, {'x-content-type-options': 'nosniff'})] * 1000})
        self.assertEqual(str(result), 'WORKER_HEADERS_OR_STATUS_DIFFER')
        self.assertEqual((clock['sleeps'], clock['requests']), ([], 4))
        self.assertNotIn('WORKER_HEADERS_OR_STATUS_DIFFER', w.PROPAGATION_CODES)
        self.assertNotIn('LIVE_ASSET_SIZE_LIMIT', w.PROPAGATION_CODES)

    def test_undeclared_and_unreleased_backend_dependencies_block(self):
        value={'backend_dependencies':{'declared':False}}
        with self.assertRaisesRegex(c.ReleaseError,'DECLARATION'): w.assert_dependencies(value,index())
        value['backend_dependencies']={'schema':'hid.frontend-dependencies/v1','declared':True,
            'reviewed_by':'test reviewer','backend_contract':'novu-v1',
            'backend_commits':{name:'c'*40 for name in w.REQUIRED_BACKEND_SERVICES['novu-v1']}}
        w.assert_dependencies(value,index())
        value['backend_dependencies']['backend_commits']['identity-api']='a'*40
        with self.assertRaisesRegex(c.ReleaseError,'NOT_DEPLOYED'): w.assert_dependencies(value,index())

    def test_html_only_accepts_exact_known_beacon_insertion(self):
        html=b'<html>source</html>'; digest=c.sha(html)
        with tempfile.TemporaryDirectory() as folder:
            root=pathlib.Path(folder); c.atomic_json(root/'config/production-html-insertions.json',{'exact_insertions':['<script>approved-analytics</script>']})
            with patch.object(w,'ROOT',root):
                self.assertTrue(w.matches(html,digest,html=True))
                self.assertTrue(w.matches(html+b'<script>approved-analytics</script>',digest,html=True))
                self.assertFalse(w.matches(html+b'<script>unknown</script>',digest,html=True))
                self.assertFalse(w.matches(html+b'<script>approved-analytics</script>',digest,html=False))

    def test_only_the_website_may_serve_the_injected_analytics_beacon(self):
        # The beacon Cloudflare injected until now, in the live HTML of each site: tolerated on the website alone. On the
        # portal, the product sites and admin it fails the release once the wait is over, and says it was the beacon.
        beacon = json.loads((w.ROOT/'config/production-html-insertions.json').read_text())['exact_insertions'][0].encode()
        self.assertEqual(w.BEACON_INSERTION_APPS, frozenset({'public'}))
        html = b'<html><script src="/entry.js"></script></html>'
        injected = html.replace(b'</html>', beacon + b'</html>')
        for app in w.HOSTS:
            # Where each site's own index.html is read (verify_live_assets).
            key = ('', True) if app == 'web' else 'provider/sign-in' if app in w.LANDING_APPS else ''
            with self.subTest(app=app):
                result, clock = self.propagation(app, {key: [(injected, 200, None)] * 1000})
                if app == 'public':
                    self.assertTrue(result['deep_link_verified'])
                    self.assertEqual(clock['sleeps'], [])
                    continue
                self.assertEqual(str(result), 'LIVE_HTML_BYTES_DIFFER')
                self.assertEqual(sum(clock['sleeps']), w.PROPAGATION_SECONDS)
                self.assertTrue(all(line['analytics_beacon'] for line in clock['printed'] if 'analytics_beacon' in line))
                # The deep link too, should only it carry the beacon.
                deep_link = 'admin/sign-in' if app == 'admin' else 'sign-in'
                result, clock = self.propagation(app, {deep_link: [(injected, 200, None)] * 1000})
                self.assertEqual(str(result), 'WORKER_DEEP_LINK_DIFFERS')
        result, clock = self.propagation('public', {'about': [(injected, 200, None)]})
        self.assertTrue(result['deep_link_verified'])
        self.assertEqual(clock['sleeps'], [])

    def test_recorded_mixed_bootstrap_can_be_selected_for_rollback(self):
        deps={'schema':'hid.frontend-dependencies/v1','declared':True,'reviewed_by':'test reviewer',
            'backend_contract':'novu-v1','backend_commits':{name:'c'*40 for name in w.REQUIRED_BACKEND_SERVICES['novu-v1']}}
        old={'status':'success','kind':'frontend','operation':'bootstrap-inventory','deployment_performed':False,
            'candidate':{'backend_dependencies':deps},'after':{app:{'version_id':'11111111-1111-1111-1111-111111111111'} for app in w.HOSTS}}
        store=unittest.mock.Mock();store.read.return_value=(old,{'VersionId':'baseline-version'})
        with tempfile.TemporaryDirectory() as folder,patch.object(w,'ROOT',pathlib.Path(folder)), \
             patch.object(w,'AWS'),patch.object(w,'Store',return_value=store), \
             patch.object(w,'context',return_value=ctx('frontend')),patch.dict(os.environ,{'GITHUB_OUTPUT':''}):
            release_id='frontend-bootstrap-'+'a'*24
            w.rollback_candidate(release_id)
            candidate=json.loads((pathlib.Path(folder)/'release/candidate.json').read_text())
            self.assertEqual(candidate['rollback_ref']['release_id'],release_id)
            self.assertEqual(set(candidate['evidence']),set(w.HOSTS))
            old['operation']='unverified'
            with self.assertRaisesRegex(c.ReleaseError,'BOOTSTRAP_RECEIPT'):w.rollback_candidate(release_id)

    def test_weighted_versions_and_missing_origin_secret_are_rejected(self):
        cloud=w.Cloudflare('a'*32,'test')
        with patch.object(cloud,'call',return_value={'deployments':[{'versions':[{'version_id':'a'*36,'percentage':50}]}]}):
            with self.assertRaisesRegex(c.ReleaseError,'SINGLE'): cloud.version('web')
        with patch.object(cloud,'call',return_value={'resources':{'bindings':[]}}):
            with self.assertRaisesRegex(c.ReleaseError,'BINDING'): cloud.check_version('web','a'*36)

    def test_wrong_domains_and_bindings_cannot_be_uploaded(self):
        with self.assertRaisesRegex(c.ReleaseError,'CONFIGURATION'):
            w.validate_config({'name':'production'},'web',pathlib.Path('assets'))

    def execute(self,fail=False,loss=False,rotate=False):
        baseline=index(); version='11111111-1111-1111-1111-111111111111'; target='22222222-2222-2222-2222-222222222222'
        before={app:{'version_id':version,'hostname':host,'origin_secret_version_id':'secret-v1',
            'archive':{'key':'production/archives/old/'+app+'.zip','version_id':'archive-v1','sha256':'a'*64}} for app,host in w.HOSTS.items()}
        baseline['frontend']=copy.deepcopy(before); current={app:version for app in w.HOSTS}; calls=[]; objects={c.INDEX_KEY:copy.deepcopy(baseline)}
        class FakeLease:
            def acquire(self): return self
            def assert_owned(self): pass
            def release(self,reconciled=True): self.released=reconciled
        lease=FakeLease()
        class FakeAWS:
            def account(self): pass
            def call(self,*args,**kwargs): return {'SecretString':'a'*32,'VersionId':'secret-v2' if rotate else 'secret-v1'}
        class FakeStore:
            def __init__(self,*args): self.bucket='hid-staging-releases-test'; self.key='test'
            def read(self,key,version=None): return copy.deepcopy(objects[key]),{'ETag':'before','VersionId':'v1'}
            def put(self,key,value,etag=None): objects[key]=copy.deepcopy(value); return {'VersionId':'v2'}
        class FakeCloud:
            def assert_domains(self): pass
            def version(self,app): return current[app]
            def check_version(self,app,version): pass
            def deploy_version(self,app,v,lease):
                lease.assert_owned(); calls.append((app,v)); current[app]=v
                if v==target and fail:
                    if loss: lease.assert_owned=lambda:c.require(False,'LEASE_LOST')
                    raise c.ReleaseError('WORKER_HEALTH_FAILED')
        old_id='frontend-12-1-'+'b'*16
        old={'status':'success','kind':'frontend','after':{app:{**row,'version_id':target} for app,row in before.items()}}
        objects['production/releases/'+old_id+'/complete.json']=old
        dependencies={'schema':'hid.frontend-dependencies/v1','declared':True,'reviewed_by':'test reviewer',
            'backend_contract':'novu-v1','backend_commits':{name:'c'*40 for name in w.REQUIRED_BACKEND_SERVICES['novu-v1']}}
        candidate=c.make_candidate(ctx('frontend'),list(w.HOSTS),{app:{'version_id':target} for app in w.HOSTS},{'prepare':'success'},
            dependencies=dependencies,rollback_ref={'release_id':old_id,'version_id':'v1','sha256':c.sha(c.canonical(old))})
        with tempfile.TemporaryDirectory() as folder:
            root=pathlib.Path(folder); c.atomic_json(root/'release/candidate.json',candidate)
            with (patch.dict(os.environ,{'EXPECTED_CANDIDATE_SHA256':c.file_sha(root/'release/candidate.json')}),patch.multiple(w,ROOT=root,
                    AWS=FakeAWS,Store=FakeStore,Cloudflare=FakeCloud,Lease=lambda *a:lease,context=lambda kind:ctx('frontend')),
                    patch.object(w,'GitHub',autospec=True) as github,patch.object(w,'notify'),
                    contextlib.redirect_stdout(io.StringIO()) as output):
                github.return_value.assert_approval.return_value={'reviewer_ids':[9]}
                # A first failed version is enough to exercise restoration; no archive download occurs.
                with self.assertRaises(c.ReleaseError): w.deploy('rollback')
        return baseline,current,calls,objects,lease,[json.loads(line) for line in output.getvalue().splitlines()]

    def test_partial_worker_failure_restores_before_versions_and_index(self):
        baseline,current,calls,objects,lease,lines=self.execute(fail=True)
        self.assertEqual(len(calls),2); self.assertTrue(lease.released)
        self.assertEqual(lines,[{'stage':'rollback','status':'restored','apps_changed':['admin']}])
        self.assertEqual(objects[c.INDEX_KEY],baseline)
        self.assertTrue(all(v=='11111111-1111-1111-1111-111111111111' for v in current.values()))

    def test_lease_loss_stops_worker_restore_and_retains_lock(self):
        baseline,current,calls,objects,lease,lines=self.execute(fail=True,loss=True)
        self.assertFalse(lease.released); self.assertEqual(len(calls),1)
        self.assertEqual(lines,[{'stage':'rollback','status':'reconciliation-required','code':'LEASE_LOST',
            'restoring':'admin','apps_changed':['admin']}])

    def test_rotated_secret_blocks_before_any_worker_mutation(self):
        baseline,current,calls,objects,lease,lines=self.execute(rotate=True)
        self.assertEqual(calls,[]); self.assertTrue(lease.released)
        self.assertEqual(lines,[])

if __name__=='__main__': unittest.main()
