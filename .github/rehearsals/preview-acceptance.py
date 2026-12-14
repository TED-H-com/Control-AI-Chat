import argparse
import difflib
import hashlib
import os
from pathlib import Path
import platform
import subprocess
import tarfile
import tempfile

REV = 'ee5c12eb092bd463475f4cccb2208acc12484835'
DIGEST = 'bdd6de267f60383f7f79201c6fe831fb9b3f2f762ed44e5a1c7e1e09d1058e0a'
HARNESS = 'd7f7e76c5ba03b674eaa8d9f54a3dd95f1ea54a60d8441de7ac8a73f6f6361eb'
ARCHIVE = 'control-ai-chat-ee5c12e-source-preview.tar.gz'
BRANCH = 'refs/heads/dot/source-preview-ee5c12e-x64'
PREFIX = 'control-ai-chat/'
ORIGINAL = """step 1 'Create a history-free archive from the exact committed revision'
git -C "$repo_dir" archive --format=tar HEAD | tar -xf - -C "$deployment_dir"
"""
REPLACE = """step 1 'Verify and extract the exact named source preview archive'
[ "$(sha256sum -- "$1" | cut -d ' ' -f1)" = '""" + DIGEST + """' ] || die 'preview digest changed before extraction'
tar -xzf "$1" --strip-components=1 -C "$deployment_dir"
"""
def require(condition, message):
    if not condition:
        raise SystemExit(message)

def digest(p):
    return hashlib.sha256(p.read_bytes()).hexdigest()

def git(source, *args):
    return subprocess.check_output(['git', '-C', str(source), *args], text=True).strip()

def main():
    parser = argparse.ArgumentParser()
    parser.add_argument('source', type=Path)
    parser.add_argument('archive', type=Path)
    parser.add_argument('--run', action='store_true')
    args = parser.parse_args()
    source, archive = args.source.resolve(strict=True), args.archive.resolve(strict=True)
    if args.run:
        require(platform.system() == 'Linux' and platform.machine() == 'x86_64'
                and os.environ.get('GITHUB_ACTIONS') == 'true'
                and os.environ.get('RUNNER_ENVIRONMENT') == 'github-hosted'
                and os.environ.get('GITHUB_REPOSITORY') == 'TED-H-com/Control-AI-Chat'
                and os.environ.get('GITHUB_REF') == BRANCH,
                'Docker run requires the exact disposable public GitHub-hosted x64 rehearsal')
        require(not subprocess.check_output(['docker','ps','-aq']).strip(),
                'Docker run requires a fresh daemon with no existing containers')
    require(git(source,'rev-parse','HEAD') == REV, 'wrong source revision')
    require(not git(source,'status','--porcelain','--untracked-files=all'), 'source checkout is dirty')
    require(archive.is_file() and archive.name == ARCHIVE
            and archive.stat().st_size == 1498694 and digest(archive) == DIGEST,
            'wrong preview filename, size or SHA-256')
    original = source/'scripts/clean-install-e2e.sh'
    require(digest(original) == HARNESS, 'original installer harness differs')
    with tarfile.open(archive, 'r:gz') as tf:
        members = tf.getmembers()
        require(len(members)==669 and tf.pax_headers.get('comment')==REV, 'wrong tar member count or revision')
        for member in members:
            require((member.name == PREFIX.rstrip('/') or member.name.startswith(PREFIX))
                    and '..' not in Path(member.name).parts and '.git' not in Path(member.name).parts
                    and (member.isfile() or member.isdir()), 'archive member invalid')
        require(tf.getmember(PREFIX+'install.sh').mode & 0o111 == 0o111, 'installer is not executable')
    before = original.read_text()
    require(before.count(ORIGINAL)==1, 'archive input hunk not unique')
    derived = before.replace(ORIGINAL,REPLACE)
    require(derived.replace(REPLACE,ORIGINAL)==before, 'additional harness modifications')
    subprocess.run(['bash','-n','-c',derived],check=True)
    print('verified preview archive='+ARCHIVE+' sha256='+DIGEST+' source='+REV,flush=True)
    if args.run:
        subprocess.run(['bash','-c',derived,str(original),str(archive)],check=True)
    else:
        with tempfile.TemporaryDirectory(prefix='preview-extract.') as staging:
            subprocess.run(['tar','-xzf',str(archive),'--strip-components=1','-C',staging],check=True)
            p=Path(staging)
            require(os.access(p/'install.sh',os.X_OK) and not (p/'.git').exists()
                    and (p/'VERSION').read_text().strip()=='0.1.0', 'unpacked preview layout invalid')
        print('CHECK ONLY: named bytes unpacked; Docker installer not run')
        print(''.join(difflib.unified_diff(before.splitlines(True),derived.splitlines(True),fromfile='original',tofile='derived')),end='')
if __name__=='__main__':
    main()

