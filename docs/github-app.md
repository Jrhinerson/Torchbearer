# GitHub CLI setup and migration

Install GitHub CLI 2.81.0 or newer on the machine running Torchbearer's backend.
Sign in with `gh auth login --hostname github.com`. Open **GitHub** on the task
board or **Settings / Connections / GitHub** to link the active saved CLI account.
Choose **Change account** in Settings to use another saved account. A remote
Torchbearer backend uses the CLI login on that remote machine.

Torchbearer uses GitHub CLI's OAuth authorization and resolves the selected login
with `gh auth token --hostname github.com --user LOGIN`. SQLite stores account
metadata and a connection UUID. Tokens are used in memory for fixed-host GitHub
HTTPS requests and numeric identity verification. Each relink changes the UUID,
invalidating old repository and board cursors. Disconnect removes the local link.

The CLI uses its normal configuration, including GH_CONFIG_DIR if configured.
Inherited GH_TOKEN, GITHUB_TOKEN, enterprise tokens, GH_HOST, and GH_DEBUG are
removed from Torchbearer's CLI subprocess environment to select the saved login.
GitHub CLI manages its credential storage and refresh behavior. Depending on its
configuration and OS availability, it can store credentials in its configuration file.

## GitHub Projects

Pull from GitHub offers Repositories and GitHub Projects. For boards, choose a
personal or organization owner and select a board. Owner suggestions include the
signed-in user and organizations. You can type another owner. Issues retain their
repository and issue number across board pages.

Reading Projects requires `read:project` access, or the broader `project` scope.
To add access, make the linked account active using
`gh auth switch --hostname github.com --user LOGIN`, then run
`gh auth refresh --hostname github.com --scopes read:project` and retry the picker.
Organization policy and repository access also apply. Board imports support
repository issues, with open/closed and optional repository filters. Issues are sorted
by creation date, newest first, across all matching board items before pagination.

## Private clones

Run `gh auth setup-git --hostname github.com` to configure Git's HTTPS credential
helper. SSH clones use the machine's SSH configuration. Git chooses clone credentials
independently of Torchbearer's selected API account.

## Upgrade from Torchbearer's GitHub App

Existing account names and numeric IDs survive migration and appear as requiring
a CLI link. Opening Settings automatically connects to the active saved CLI account. The old App token cannot
be converted into a GitHub CLI OAuth grant.

After verifying the new connection, open GitHub Settings ? Applications ?
Authorized GitHub Apps, select the old Torchbearer application, and revoke its
authorization. If desired, remove its installation from Installed GitHub Apps.

Old Torchbearer vault entries can be removed through the OS credential manager.
Their service name is `Torchbearer:github:<namespace>:<uuid>`, with username `oauth`.
The namespace is the first 24 hexadecimal characters of SHA-256 of the resolved
Torchbearer data-directory path. The UUID is the old credential_id, renamed to
connection_id during upgrade. Record that UUID from a database backup made before
relinking. On Windows use Credential Manager, on macOS use Keychain Access, and
on Linux use the credential manager for your Secret Service provider.

## References

- [GitHub CLI login](https://cli.github.com/manual/gh_auth_login)
- [GitHub CLI account selection](https://cli.github.com/manual/gh_auth_token)
- [Git credential helper](https://cli.github.com/manual/gh_auth_setup-git)
- [GitHub Projects API](https://docs.github.com/en/graphql/reference/projects)
- [OAuth scopes](https://docs.github.com/en/apps/oauth-apps/building-oauth-apps/scopes-for-oauth-apps)
