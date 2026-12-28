"""Exercise release routing through the downloaded entry points, without installing."""
import hashlib
import io
import json
import os
from pathlib import Path
import re
import ssl
import sys
import tempfile
import types
import unittest
import urllib.error
from contextlib import redirect_stdout
from unittest.mock import patch

ROOT = Path(__file__).resolve().parents[2]
DEFAULT = {"schema": 1, "primary": "github", "mirrors": [{"id": "sourceforge", "provider": "sourceforge",
    "baseUrl": "https://downloads.sourceforge.net/project/nora-tavern/"}]}
DOMESTIC = {"schema": 1, "primary": "domestic", "mirrors": [{"id": "domestic",
    "baseUrl": "https://sealed.example/nora/"}, DEFAULT["mirrors"][0]]}
JIHULAB = {"schema": 1, "primary": "jihulab", "mirrors": [{"id": "jihulab", "provider": "jihulab",
    "baseUrl": "https://jihulab.com/api/v4/projects/123/packages/generic/nora-tavern/",
    "channelBaseUrl": "https://jihulab.com/fixture/nora/-/raw/release-channels/"}, DEFAULT["mirrors"][0]]}
BLOCK = re.compile(r"# BEGIN BUILD-OWNED RELEASE SOURCES\n.*?\n# END BUILD-OWNED RELEASE SOURCES", re.S)
TAG = "v2.4.3"
REPO = "LoveMaker-art/noras-tavern"
COMMIT = "a" * 40


def configure(code, config):
    replacement = "# BEGIN BUILD-OWNED RELEASE SOURCES\nRELEASE_SOURCES = json.loads(" + repr(json.dumps(config)) + ")\n# END BUILD-OWNED RELEASE SOURCES"
    updated, count = BLOCK.subn(lambda _: replacement, code)
    if count != 1:
        raise AssertionError("Each standalone entry must contain one build-owned sources block")
    return updated


class Response(io.BytesIO):
    def __init__(self, body, url):
        super().__init__(body)
        self.url = url
    def geturl(self):
        return self.url


def module_at(relative, config=None):
    file = ROOT / relative
    module = types.ModuleType("standalone_release_test")
    module.__file__ = str(file)
    code = file.read_text()
    exec(compile(configure(code, config) if config else code, str(file), "exec"), module.__dict__)
    return module


def loader_code(entry, config):
    text = (ROOT / entry).read_text()
    if entry.endswith('.ps1'):
        code = text.split("$Loader = @'\n", 1)[1].split("\n'@", 1)[0]
    else:
        code = text.split('TARGET=$("$PY" -B - "$WORK" "$@" <<\'PY\'\n', 1)[1].split("\nPY\n", 1)[0]
    return configure(code, config)


class StandaloneReleaseSources(unittest.TestCase):
    def test_first_installer_app_only_resolves_original_core_and_rejects_changed_bytes(self):
        module = module_at('ops/installer/bootstrap.py', JIHULAB)
        digest = lambda value: hashlib.sha256(value).hexdigest()
        core = {'schema': 'tavern-release/v2', 'candidate': False, 'commit': COMMIT,
                'versions': {'tavern': '2.4.2'}, 'archives': {}}
        payload = {name: name.encode() for name in module.ASSETS[2:]}
        for name, raw in payload.items():
            core['archives'][name] = {'name': name, 'sha256': digest(raw), 'size': len(raw)}
        payload['release-manifest.json'] = json.dumps(core).encode()
        payload['SHA256SUMS'] = '\n'.join(digest(raw)+'  '+name for name, raw in payload.items()).encode()
        system = {'schema': 'nora-system/v1', 'version': '2.4.2', 'commit': 'b'*40,
                  'platform': 'darwin', 'arch': 'arm64',
                  'publication': {'schema': 'nora-component-publication/1', 'tag': TAG}, 'files': {}}
        physical = {}
        for name, raw in payload.items():
            asset = 'darwin-arm64-'+name
            system['files'][name] = {'asset': asset, 'size': len(raw), 'sha256': digest(raw)}
            physical[asset] = raw
        reference = {'schema': 'nora-core-reference/1', 'tag': 'v2.4.2', 'commit': COMMIT,
                     'manifests': {'darwin-arm64': system['files']['release-manifest.json']}}
        system['coreRelease'] = reference
        product = {**core, 'commit': 'b'*40, 'publication': system['publication'], 'coreRelease': reference}
        physical.update({'release-manifest.json': json.dumps(product).encode(), 'SHA256SUMS': b'product checksums',
                         'nora-system-darwin-arm64.json': json.dumps(system).encode()})
        release = self.catalogue(physical)
        release['asset_index'] = {asset['name']: asset for asset in release['assets']}
        def download(_release, name, target, *, expected_sha256=None):
            raw = physical[name]
            self.assertEqual(digest(raw), expected_sha256 or _release['asset_index'][name]['digest'][7:])
            target.write_bytes(raw)
        with tempfile.TemporaryDirectory() as temporary, patch.object(module, 'select_release', return_value=release), \
                patch.object(module, 'download_asset', side_effect=download), patch.object(module.sys, 'platform', 'darwin'), \
                patch.object(module.platform, 'machine', return_value='arm64'):
            directory = Path(temporary)
            module.download_release(directory, desktop=True)
            self.assertEqual((directory/'release-manifest.json').read_bytes(), payload['release-manifest.json'])
            self.assertEqual(module.verify_release(directory), digest(payload['release-manifest.json']))
            self.assertEqual(json.loads((directory/'release-manifest.json').read_text())['commit'], COMMIT)
            physical['darwin-arm64-release-manifest.json'] += b' '
            with self.assertRaises(AssertionError):
                module.download_release(directory, desktop=True)

    def test_headless_install_follows_core_anchor_without_requesting_a_desktop_platform(self):
        module = module_at('ops/installer/bootstrap.py', JIHULAB)
        digest = lambda raw: hashlib.sha256(raw).hexdigest()
        core = {'schema': 'tavern-release/v2', 'candidate': False, 'commit': COMMIT,
                'versions': {'tavern': '2.4.2'}, 'archives': {}}
        archives = {name: name.encode() for name in module.ASSETS[2:]}
        for name, raw in archives.items():
            core['archives'][name] = {'name': name, 'sha256': digest(raw), 'size': len(raw)}
        original_files = {**archives, 'release-manifest.json': json.dumps(core).encode()}
        original_files['SHA256SUMS'] = '\n'.join(digest(raw) + '  ' + name for name, raw in original_files.items()).encode()
        product = {**core, 'commit': 'b' * 40, 'publication': {'schema': 'nora-component-publication/1', 'tag': TAG},
            'coreRelease': {'schema': 'nora-core-reference/1', 'tag': 'v2.4.2', 'commit': COMMIT, 'manifests': {}}}
        published = {'release-manifest.json': json.dumps(product).encode(), 'SHA256SUMS': b'new publication'}
        current, original = self.catalogue(published), self.catalogue(original_files)
        original['tag_name'] = 'v2.4.2'
        for release in (current, original):
            release['asset_index'] = {item['name']: item for item in release['assets']}
        requests = []
        def select(tag=None):
            return original if tag == 'v2.4.2' else current
        def download(release, name, target, **_):
            requests.append(name)
            target.write_bytes((original_files if release is original else published)[name])
        with tempfile.TemporaryDirectory() as directory, patch.object(module, 'select_release', side_effect=select), \
                patch.object(module, 'download_asset', side_effect=download), patch.object(module.sys, 'platform', 'linux'):
            self.assertEqual(module.download_release(Path(directory))['tag_name'], 'v2.4.2')
            self.assertEqual(module.verify_release(Path(directory)), digest(original_files['release-manifest.json']))
            self.assertFalse(any(name.startswith('nora-system-') for name in requests))

    def test_first_installer_accepts_component_publication_and_keeps_fixed_batch_checks(self):
        module=module_at('ops/installer/bootstrap.py',JIHULAB)
        with tempfile.TemporaryDirectory() as temporary:
            directory=Path(temporary)
            manifest={'schema':'tavern-release/v2','versions':{'tavern':'2.4.2'},'commit':COMMIT,
                      'publication':{'schema':'nora-component-publication/1','tag':TAG},'archives':{}}
            for name in module.ASSETS[2:]:
                manifest['archives'][name]={'name':name,'sha256':'f'*64,'size':1}
            files={name:b'x' for name in module.ASSETS}
            files['release-manifest.json']=json.dumps(manifest).encode()
            release=self.catalogue(files);release['asset_index']={asset['name']:asset for asset in release['assets']}
            def download(_release,name,target,**_options):target.write_bytes(files[name])
            with patch.object(module,'select_release',return_value=release),patch.object(module,'download_asset',side_effect=download):
                self.assertEqual(module.download_release(directory)['tag_name'],TAG)
            manifest['publication']['tag']='v2.4.4';files['release-manifest.json']=json.dumps(manifest).encode()
            with patch.object(module,'select_release',return_value=release),patch.object(module,'download_asset',side_effect=download) as fetch:
                with self.assertRaises(RuntimeError):module.download_release(directory)
                self.assertEqual(fetch.call_count,2,'Reject mismatched batch before payload download')

    def test_bootstrap_fixes_target_bytes_before_extraction_and_forwards_batch_to_actor(self):
        module = module_at('ops/updater/bootstrap.py', JIHULAB)
        with tempfile.TemporaryDirectory() as temporary:
            root = Path(temporary);home=root/'hermes';home.mkdir();install=root/'tavern';install.mkdir();release=root/'release';release.mkdir()
            manifest={'versions':{'tavern':'2.4.2'},'commit':COMMIT,
                      'publication':{'schema':'nora-component-publication/1','tag':TAG}}
            digest='f'*64;sums={'release-manifest.json':digest}
            args=['bootstrap','--hermes-home',str(home),'--install-root',str(install),'--release-dir',str(release),
                  '--apply','--confirm','--tag',TAG,'--target-commit',COMMIT,'--target-manifest-sha256',digest,
                  '--request-id','12345678-1234-4234-8234-123456789012','--operation-request-id','12345678-1234-4234-8234-123456789013']
            def extract(_bundle,runner,_manifest):
                task=runner/'ops/updater/task.py';task.parent.mkdir(parents=True);task.write_text('# independently owned task')
            for mismatch in ['digest','tag','commit',None]:
                selected={**manifest}
                if mismatch=='tag':selected['publication']={**manifest['publication'],'tag':'v2.4.4'}
                if mismatch=='commit':selected['commit']='b'*40
                actual='0'*64 if mismatch=='digest' else digest
                with self.subTest(mismatch=mismatch),patch.object(sys,'argv',args),\
                        patch.object(module,'resolve_update_target',return_value=(home,install)),\
                        patch.object(module,'verify_metadata',return_value=(selected,actual,sums)),\
                        patch.object(module,'required_archives',return_value=([],'incremental')),\
                        patch.object(module,'verify_archives') as verify,\
                        patch.object(module,'extract_runner',side_effect=extract) as extraction,\
                        patch.object(module.subprocess,'run',return_value=types.SimpleNamespace(returncode=0)) as run:
                    if mismatch:
                        with self.assertRaises(RuntimeError):module.main()
                        verify.assert_not_called();extraction.assert_not_called();run.assert_not_called()
                    else:
                        with self.assertRaises(SystemExit) as result:module.main()
                        self.assertEqual(result.exception.code,0)
                        command=run.call_args.args[0]
                        self.assertEqual(command[command.index('--tag')+1],TAG)
                        self.assertEqual(command[command.index('--target-manifest-sha256')+1],digest)
                        self.assertEqual(command[command.index('--request-id')+1],args[args.index('--request-id')+1])
                        self.assertEqual(command[command.index('--operation-request-id')+1],args[args.index('--operation-request-id')+1])
            for option in ['--request-id','--operation-request-id']:
                invalid=list(args);invalid[invalid.index(option)+1]='unsafe identity'
                with self.subTest(option=option),patch.object(sys,'argv',invalid),patch.object(module,'resolve_update_target') as resolve:
                    with self.assertRaises(RuntimeError):module.main()
                    resolve.assert_not_called()

    def test_component_batch_binding_is_explicit_and_keeps_legacy_checks(self):
        module = module_at('ops/updater/bootstrap.py', JIHULAB)
        manifest = {'versions': {'tavern': '2.4.2'}, 'commit': COMMIT,
                    'publication': {'schema': 'nora-component-publication/1', 'tag': TAG}}
        self.assertEqual(module.publication_tag(manifest), TAG)
        module.validate_shared_manifest({'tag_name': TAG}, manifest)
        for value in [None, {'schema': 'unknown', 'tag': TAG},
                      {'schema': 'nora-component-publication/1', 'tag': 'v2.4.4'},
                      {'schema': 'nora-component-publication/1', 'tag': TAG, 'untrusted': True}]:
            with self.subTest(value=value), self.assertRaises(RuntimeError):
                module.validate_shared_manifest({'tag_name': TAG}, {**manifest, 'publication': value})
        legacy = {**manifest}; legacy.pop('publication')
        with self.assertRaises(RuntimeError):
            module.validate_shared_manifest({'tag_name': TAG}, legacy)
        module.validate_shared_manifest({'tag_name': 'v2.4.2'}, legacy)

    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.directory = Path(self.temp.name)
        self.payload = b"verified standalone payload"
        self.sha = hashlib.sha256(self.payload).hexdigest()

    def catalogue(self, files):
        return {"tag_name": TAG, "draft": False, "prerelease": False, "assets": [
            {"name": name, "state": "uploaded", "size": len(body), "digest": "sha256:" + hashlib.sha256(body).hexdigest(),
             "browser_download_url": f"https://github.com/{REPO}/releases/download/{TAG}/{name}"}
            for name, body in files.items()]}

    def test_bootstraps_query_and_download_domestic_first_with_same_tag_identity(self):
        for entry in ["ops/installer/bootstrap.py", "ops/updater/bootstrap.py"]:
            module = module_at(entry, DOMESTIC)
            release = self.catalogue({"a.tar.gz": self.payload})
            requests = []
            def fetch(url, **kwargs):
                requests.append(url)
                return Response(json.dumps(release).encode() if url.endswith("stable.json") else self.payload, url)
            target = self.directory / "asset"
            with self.subTest(entry=entry), patch.object(module, "open_source", side_effect=fetch):
                selected = module.select_release()
                module.download_asset(selected, "a.tar.gz", target, expected_sha256=self.sha)
            self.assertEqual(requests, ["https://sealed.example/nora/channels/stable.json",
                f"https://sealed.example/nora/releases/{TAG}/a.tar.gz"])
            self.assertEqual(target.read_bytes(), self.payload)

    def test_bootstraps_keep_legacy_fallback_after_domestic_network_failures(self):
        for entry in ["ops/installer/bootstrap.py", "ops/updater/bootstrap.py"]:
            module = module_at(entry, JIHULAB)
            requested = []
            def fetch(url, **kwargs):
                requested.append(url)
                if not url.startswith("https://github.com/"):
                    raise urllib.error.HTTPError(url, 403, "Forbidden", {}, None)
                return Response(self.payload, url)
            url = f"https://github.com/{REPO}/releases/download/{TAG}/a.tar.gz"
            with self.subTest(entry=entry), patch.object(module, "open_source", side_effect=fetch):
                module.download(url, self.directory / "asset", expected_sha256=self.sha, expected_size=len(self.payload))
            self.assertEqual(requested, [JIHULAB["mirrors"][0]["baseUrl"] + TAG + "/a.tar.gz", url])
            module.validate_source(DEFAULT['mirrors'][0]['baseUrl'].replace('downloads.sourceforge.net',
                'zenlayer.dl.sourceforge.net')+TAG+'/a.tar.gz?via=mirror', DEFAULT['mirrors'][0]['baseUrl']+TAG+'/a.tar.gz')

    def test_bootstraps_do_not_hide_domestic_hash_or_certificate_failures(self):
        for entry in ['ops/installer/bootstrap.py', 'ops/updater/bootstrap.py']:
            module = module_at(entry, JIHULAB)
            target = self.directory / 'asset'
            target.write_bytes(b'previous verified bytes')
            url = f'https://github.com/{REPO}/releases/download/{TAG}/a.tar.gz'
            source = JIHULAB['mirrors'][0]['baseUrl'] + TAG + '/a.tar.gz'
            for failure in ['hash', 'certificate']:
                response = Response(b'x' * len(self.payload), source)
                error = urllib.error.URLError(ssl.SSLCertVerificationError('invalid certificate'))
                with self.subTest(entry=entry, failure=failure), patch.object(module, 'open_source',
                        side_effect=error if failure == 'certificate' else None, return_value=response) as fetch:
                    with self.assertRaises(Exception):
                        module.download(url, target, expected_sha256=self.sha, expected_size=len(self.payload))
                self.assertEqual(fetch.call_count, 1)
                self.assertEqual(target.read_bytes(), b'previous verified bytes')

    def test_initial_loaders_freeze_release_and_verify_both_bytes_before_execution(self):
        for entry in ["ops/installer/install.sh", "ops/updater/install.sh", "ops/installer/install.ps1"]:
            code = loader_code(entry, DOMESTIC)
            first = "installer" in entry
            name = "nora-tavern-first-install-bootstrap.py" if first else "tavern-updater-bootstrap.py"
            manifest_name = "first-install-manifest.json" if first else "bootstrap-manifest.json"
            scope = "nora-tavern-first-install-bootstrap" if first else "tavern-updater-bootstrap"
            bootstrap = b"raise AssertionError('loader must not execute bootstrap')\n"
            files = {name: bootstrap, manifest_name: json.dumps({"scope": scope, "commit": COMMIT,
                "sha256": hashlib.sha256(bootstrap).hexdigest()}).encode()}
            catalogue = self.catalogue(files)
            requests = []
            class Opener:
                def open(self, request, **kwargs):
                    url = request.full_url
                    requests.append(url)
                    return Response(json.dumps(catalogue).encode() if url.endswith("stable.json") else files[url.rsplit("/", 1)[1]], url)
            with self.subTest(entry=entry), patch.object(sys, "argv", ["loader", self.temp.name]), \
                    patch("urllib.request.build_opener", return_value=Opener()), redirect_stdout(io.StringIO()) as output:
                exec(compile(code, entry + " loader", "exec"), {})
            self.assertEqual(output.getvalue().strip(), TAG + " " + COMMIT)
            self.assertEqual((self.directory / name).read_bytes(), bootstrap)
            self.assertEqual(requests[0], "https://sealed.example/nora/channels/stable.json")
            self.assertTrue(all(f"/releases/{TAG}/" in url for url in requests[1:]))

    def test_loader_hash_and_redirect_failures_do_not_fall_back_or_execute_downloaded_code(self):
        for entry in ['ops/installer/install.sh', 'ops/updater/install.sh', 'ops/installer/install.ps1']:
            first = 'installer' in entry
            name = 'nora-tavern-first-install-bootstrap.py' if first else 'tavern-updater-bootstrap.py'
            manifest_name = 'first-install-manifest.json' if first else 'bootstrap-manifest.json'
            scope = 'nora-tavern-first-install-bootstrap' if first else 'tavern-updater-bootstrap'
            files = {name: self.payload, manifest_name: json.dumps({'scope': scope, 'commit': COMMIT, 'sha256': self.sha}).encode()}
            catalogue = self.catalogue(files)
            for failure in ['hash', 'redirect', 'certificate']:
                requests = []
                class Opener:
                    def open(self, request, **kwargs):
                        url = request.full_url
                        requests.append(url)
                        if failure == 'certificate':
                            raise urllib.error.URLError(ssl.SSLCertVerificationError('invalid certificate'))
                        if url.endswith('stable.json'):
                            return Response(json.dumps(catalogue).encode(), url)
                        body = files[url.rsplit('/', 1)[1]]
                        if url.endswith(name):
                            return Response(b'x' * len(body) if failure == 'hash' else body,
                                'https://evil.example/'+name if failure == 'redirect' else url)
                        return Response(body, url)
                with self.subTest(entry=entry, failure=failure), patch.object(sys, 'argv', ['loader', self.temp.name]), \
                        patch('urllib.request.build_opener', return_value=Opener()), redirect_stdout(io.StringIO()) as output:
                    with self.assertRaises(Exception):
                        exec(compile(loader_code(entry, DOMESTIC), entry+' loader', 'exec'), {})
                self.assertEqual(output.getvalue(), '')
                self.assertEqual(len(requests), 1 if failure == 'certificate' else 3)
                self.assertTrue(all(url.startswith('https://sealed.example/') for url in requests))

    def test_first_loaders_keep_historical_no_digest_catalogues_and_verify_manifest_sha(self):
        name = 'nora-tavern-first-install-bootstrap.py'
        files = {name: self.payload, 'first-install-manifest.json': json.dumps({
            'scope': 'nora-tavern-first-install-bootstrap', 'commit': COMMIT, 'sha256': self.sha}).encode()}
        catalogue = self.catalogue(files)
        for asset in catalogue['assets']:
            asset.pop('digest')
        for entry in ['ops/installer/install.sh', 'ops/installer/install.ps1']:
            for tampered in (False, True):
                requests = []
                class Opener:
                    def open(self, request, **kwargs):
                        url = request.full_url
                        requests.append(url)
                        if url.endswith('stable.json'):
                            return Response(json.dumps(catalogue).encode(), url)
                        body = files[url.rsplit('/', 1)[1]]
                        return Response(b'x'*len(body) if tampered and url.endswith(name) else body, url)
                with self.subTest(entry=entry, tampered=tampered), patch.object(sys, 'argv', ['loader', self.temp.name]), \
                        patch('urllib.request.build_opener', return_value=Opener()), redirect_stdout(io.StringIO()) as output:
                    if tampered:
                        with self.assertRaisesRegex(SystemExit, 'checksum'):
                            exec(compile(loader_code(entry, DOMESTIC), entry+' loader', 'exec'), {})
                    else:
                        exec(compile(loader_code(entry, DOMESTIC), entry+' loader', 'exec'), {})
                        self.assertEqual(output.getvalue().strip(), TAG+' '+COMMIT)
                self.assertEqual(len(requests), 3)

    def test_checker_uses_domestic_channel_and_preserves_beta_format(self):
        with patch.dict(os.environ, {"HERMES_HOME": self.temp.name}, clear=True):
            checker = module_at("ops/scripts/nora-tavern-update-check.py", JIHULAB)
        with patch.object(checker, "query_release", return_value={"tag_name": TAG, "body": "sealed summary"}) as query:
            self.assertEqual(checker.latest_release(), (TAG[1:], "sealed summary"))
        self.assertEqual(query.call_args.args[0], JIHULAB["mirrors"][0]["channelBaseUrl"] + "channels/stable.json")
        home = self.directory / 'hermes'
        home.mkdir()
        (home/'nora-instance.json').write_text(json.dumps({'schema': 1, 'releaseChannel': 'beta',
            'noraHome': self.temp.name, 'hermesHome': str(home), 'installRoot': str(self.directory/'tavern'), 'port': 8799}))
        with patch.dict(os.environ, {'HERMES_HOME': str(home)}, clear=True):
            checker = module_at('ops/scripts/nora-tavern-update-check.py', JIHULAB)
        releases = [{'tag_name': 'v2.4.3-beta.1', 'draft': False, 'prerelease': True},
            {'tag_name': 'v2.4.3-beta.2', 'draft': False, 'prerelease': True}]
        with patch.object(checker, 'query_release', return_value=releases) as query:
            self.assertEqual(checker.latest_release()[0], '2.4.3-beta.2')
        self.assertEqual(query.call_args.args[0], JIHULAB['mirrors'][0]['channelBaseUrl']+'channels/beta.json')

    def test_checker_keeps_explicit_local_file_override_and_rejects_online_override(self):
        local = (self.directory/'release.json').as_uri()
        with patch.dict(os.environ, {'HERMES_HOME': self.temp.name, 'TAVERN_RELEASE_API_URL': local}, clear=True):
            checker = module_at('ops/scripts/nora-tavern-update-check.py', JIHULAB)
        self.assertEqual(checker.RELEASE_URLS, (local,))
        with patch.dict(os.environ, {'HERMES_HOME': self.temp.name, 'TAVERN_RELEASE_API_URL': 'https://evil.example/release.json'}, clear=True):
            with self.assertRaisesRegex(RuntimeError, 'file://'):
                module_at('ops/scripts/nora-tavern-update-check.py', JIHULAB)

    def test_build_owned_provider_redirects_never_contact_other_hosts_or_paths(self):
        for entry in ["ops/installer/bootstrap.py", "ops/updater/bootstrap.py"]:
            module = module_at(entry, JIHULAB)
            source = JIHULAB["mirrors"][0]["baseUrl"] + TAG + "/a.tar.gz"
            for target in [source.replace("jihulab.com", "evil.example"), source.replace(TAG, "v2.4.2"), source + "?token=external"]:
                with self.subTest(entry=entry, target=target), self.assertRaisesRegex(RuntimeError, "受信任"):
                    module.ReleaseRedirect().redirect_request(module.urllib.request.Request(source), None, 302, "", {}, target)

    def test_us006_release_channel_single_source_four_level_contract(self):
        rc = module_at("ops/updater/release_channel.py")
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp).resolve()
            (root / "tavern-updates").mkdir(parents=True)
            # 2.7.3 flat cloud instance (no nora-instance.json, no env)
            (root / "tavern-updates/installed.json").write_text(json.dumps({"version": "2.7.3"}))
            self.assertEqual(rc.resolve_release_channel(tag="v3.0.0-beta.17", env_channel=None, hermes_home=root, install_root=root), "beta")
            self.assertEqual(rc.resolve_release_channel(tag="v3.0.0", env_channel=None, hermes_home=root, install_root=root), "stable")
            self.assertEqual(rc.resolve_release_channel(tag=None, env_channel=None, hermes_home=root, install_root=root), "stable")
            # Conflict between explicit --tag and explicit NORA_RELEASE_CHANNEL
            with self.assertRaisesRegex(ValueError, "冲突"):
                rc.resolve_release_channel(tag="v3.0.0-beta.17", env_channel="stable", hermes_home=root, install_root=root)
            with self.assertRaisesRegex(ValueError, "冲突"):
                rc.resolve_release_channel(tag="v3.0.0", env_channel="beta", hermes_home=root, install_root=root)
            # Invalid env value never silently falls back
            with self.assertRaisesRegex(ValueError, "无效"):
                rc.resolve_release_channel(tag=None, env_channel="nightly", hermes_home=root, install_root=root)
            # Flat beta instance auto-continues beta without nora-instance.json
            (root / "tavern-updates/installed.json").write_text(json.dumps({"version": "3.0.0-beta.16"}))
            self.assertEqual(rc.resolve_release_channel(tag=None, env_channel=None, hermes_home=root, install_root=root), "beta")
            self.assertFalse((root / "nora-instance.json").exists())
            # Beta instance switching back to stable via explicit --tag or env
            self.assertEqual(rc.resolve_release_channel(tag="v3.0.0", env_channel=None, hermes_home=root, install_root=root), "stable")
            self.assertEqual(rc.resolve_release_channel(tag=None, env_channel="stable", hermes_home=root, install_root=root), "stable")
            # Existing nora-instance.json releaseChannel takes priority over installed.json
            (root / "nora-instance.json").write_text(json.dumps({"schema": 1, "releaseChannel": "stable"}))
            self.assertEqual(rc.resolve_release_channel(tag=None, env_channel=None, hermes_home=root, install_root=root), "stable")

    def test_us006_task_and_update_checker_converge_on_flat_beta_and_explicit_tag(self):
        task_mod = module_at("ops/updater/task.py")
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp).resolve()
            (root / "tavern-updates").mkdir(parents=True)
            (root / "tavern-updates/installed.json").write_text(json.dumps({"version": "2.7.3"}))
            (root / "config.yaml").write_text(
                f"mcp_servers:\n  nora:\n    args:\n      - {root}/apps/nora-mcp/dist/server.js\n    env:\n      NORA_MCP_PROJECT_ROOT: {root}/apps/tavern-runtime\n      NORA_MCP_STATE_ROOT: {root}/tavern-state\n      NORA_MCP_BASE_URL: http://127.0.0.1:8799\n"
            )

            def invoke_task(argv, env):
                captured = {}

                def fake_run(cmd, *, input=None, **_kw):
                    captured["payload"] = json.loads(input)
                    return types.SimpleNamespace(returncode=0)

                with patch.dict(os.environ, env, clear=True), \
                        patch.object(sys, "argv", ["task.py", *argv]), \
                        patch.object(task_mod, "installation", return_value=(root, root, root)), \
                        patch.object(task_mod, "node_for", return_value="/usr/bin/node"), \
                        patch.object(task_mod.subprocess, "run", side_effect=fake_run):
                    with self.assertRaises(SystemExit) as ex:
                        task_mod.main()
                    self.assertEqual(ex.exception.code, 0)
                return captured["payload"]

            # 2.7.3 flat instance + --tag v3.0.0-beta.17 without env -> channel='beta'
            p1 = invoke_task(["--apply", "--confirm", "--hermes-home", str(root), "--tag", "v3.0.0-beta.17"], {})
            self.assertEqual(p1["channel"], "beta")
            self.assertFalse((root / "nora-instance.json").exists())

            # Conflict: --tag v3.0.0-beta.17 + NORA_RELEASE_CHANNEL=stable -> raises ValueError
            with patch.dict(os.environ, {"NORA_RELEASE_CHANNEL": "stable"}, clear=True), \
                    patch.object(sys, "argv", ["task.py", "--apply", "--confirm", "--hermes-home", str(root), "--tag", "v3.0.0-beta.17"]), \
                    patch.object(task_mod, "installation", return_value=(root, root, root)), \
                    patch.object(task_mod, "node_for", return_value="/usr/bin/node"):
                with self.assertRaisesRegex(ValueError, "冲突"):
                    task_mod.main()

            # Flat 3.0.0-beta.16 instance without env/tag -> both task.py & nora-tavern-update-check.py resolve 'beta'
            (root / "tavern-updates/installed.json").write_text(json.dumps({"version": "3.0.0-beta.16"}))
            p2 = invoke_task(["--check", "--hermes-home", str(root)], {})
            self.assertEqual(p2["channel"], "beta")
            p3 = invoke_task(["--apply", "--confirm", "--hermes-home", str(root), "--tag", "v3.0.0"], {})
            self.assertEqual(p3["channel"], "stable")

            with patch.dict(os.environ, {"HERMES_HOME": str(root), "TAVERN_DATA_ROOT": str(root)}, clear=True):
                checker = module_at("ops/scripts/nora-tavern-update-check.py", JIHULAB)
            self.assertEqual(checker.CHANNEL, "beta")
            self.assertFalse((root / "nora-instance.json").exists())

            with patch.dict(os.environ, {"HERMES_HOME": str(root), "TAVERN_DATA_ROOT": str(root), "NORA_RELEASE_CHANNEL": "stable"}, clear=True):
                checker_stable = module_at("ops/scripts/nora-tavern-update-check.py", JIHULAB)
            self.assertEqual(checker_stable.CHANNEL, "stable")

            with patch.dict(os.environ, {"HERMES_HOME": str(root), "TAVERN_DATA_ROOT": str(root), "NORA_RELEASE_CHANNEL": "nightly"}, clear=True):
                with self.assertRaisesRegex(ValueError, "无效"):
                    module_at("ops/scripts/nora-tavern-update-check.py", JIHULAB)

    def test_v301_checker_beta_channel_graduates_to_higher_stable_and_handles_errors(self):
        home = self.directory / "beta-grad-home"
        (home / "tavern-updates").mkdir(parents=True)
        (home / "tavern-updates/installed.json").write_text(json.dumps({"version": "3.0.0-beta.20"}))
        with patch.dict(os.environ, {"HERMES_HOME": str(home), "TAVERN_DATA_ROOT": str(home)}, clear=True):
            checker = module_at("ops/scripts/nora-tavern-update-check.py", JIHULAB)
        self.assertEqual(checker.CHANNEL, "beta")

        beta_url = JIHULAB["mirrors"][0]["channelBaseUrl"] + "channels/beta.json"
        stable_url = JIHULAB["mirrors"][0]["channelBaseUrl"] + "channels/stable.json"
        beta_rows = [{"tag_name": "v3.0.0-beta.20", "draft": False, "prerelease": True, "body": "beta notes"}]
        stable_row = {"tag_name": "v3.0.1", "draft": False, "prerelease": False, "body": "stable notes"}

        # 1. Higher stable v3.0.1 beats v3.0.0-beta.20
        seen = []

        def query_both(url, _timeout):
            seen.append(url)
            if url == beta_url:
                return beta_rows
            if url == stable_url:
                return stable_row
            raise AssertionError(f"Unexpected URL: {url}")

        with patch.object(checker, "query_release", side_effect=query_both):
            self.assertEqual(checker.latest_release(), ("3.0.1", "stable notes"))
        self.assertIn(beta_url, seen)
        self.assertIn(stable_url, seen)

        # 2. Higher beta v3.0.2-beta.1 beats stable v3.0.1
        def query_higher_beta(url, _timeout):
            if url == beta_url:
                return [{"tag_name": "v3.0.2-beta.1", "draft": False, "prerelease": True, "body": "new beta"}]
            if url == stable_url:
                return stable_row
            raise AssertionError(f"Unexpected URL: {url}")

        with patch.object(checker, "query_release", side_effect=query_higher_beta):
            self.assertEqual(checker.latest_release(), ("3.0.2-beta.1", "new beta"))

        # 3. Network error on stable probe is non-fatal when beta candidate exists
        def query_stable_network_fail(url, _timeout):
            if url == beta_url:
                return beta_rows
            raise urllib.error.URLError("temporary network issue")

        with patch.object(checker, "query_release", side_effect=query_stable_network_fail):
            self.assertEqual(checker.latest_release(), ("3.0.0-beta.20", "beta notes"))

        # 4. SSL certificate error on stable probe is NEVER swallowed
        def query_stable_ssl_fail(url, _timeout):
            if url == beta_url:
                return beta_rows
            raise urllib.error.URLError(ssl.SSLCertVerificationError("bad cert"))

        with patch.object(checker, "query_release", side_effect=query_stable_ssl_fail):
            with self.assertRaises(urllib.error.URLError):
                checker.latest_release()

        # 5. Explicit LOCAL_RELEASE_URL (file://) does NOT probe online stable channel
        local_file = home / "local-beta.json"
        local_file.write_text(json.dumps(beta_rows), encoding="utf-8")
        with patch.dict(os.environ, {"HERMES_HOME": str(home), "TAVERN_DATA_ROOT": str(home), "TAVERN_RELEASE_API_URL": local_file.as_uri()}, clear=True):
            local_checker = module_at("ops/scripts/nora-tavern-update-check.py", JIHULAB)
        local_seen = []

        def query_local(url, _timeout):
            local_seen.append(url)
            self.assertEqual(url, local_file.as_uri())
            return beta_rows

        with patch.object(local_checker, "query_release", side_effect=query_local):
            self.assertEqual(local_checker.latest_release(), ("3.0.0-beta.20", "beta notes"))
        self.assertEqual(local_seen, [local_file.as_uri()])

        # 6. GitHub-only paginated /releases catalogue graduates to higher stable without an extra /releases/latest request
        github_first = f"https://api.github.com/repos/{checker.REPO}/releases?per_page=10&page=1"
        checker.RELEASE_URLS = (github_first,)
        github_seen = []

        def query_github_catalogue(url, _timeout):
            github_seen.append(url)
            self.assertEqual(url, github_first)
            return [stable_row, *beta_rows]

        with patch.object(checker, "query_release", side_effect=query_github_catalogue):
            self.assertEqual(checker.latest_release(), ("3.0.1", "stable notes"))
        self.assertEqual(github_seen, [github_first])


if __name__ == "__main__":
    unittest.main()
