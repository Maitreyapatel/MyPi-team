# Security

**Found a hole? Please tell us in private:**
[report it here](https://github.com/Maitreyapatel/MyPi-team/security/advisories/new). Not in an issue. We answer as soon as
we can, and we name you in the release notes if you like.

**What helps:** the version, what you did, and what someone could do with it. Try it on a server of your own. Please do not
try it on MyPi Cloud: other people's work is there. It runs the same code.

**Which versions get fixes:** the newest one only. Upgrades keep your data, see [upgrade](docs/upgrade.md). To hear of a fix,
press Watch → Custom → Releases on the [repository's page](https://github.com/Maitreyapatel/MyPi-team). Your server calls
nobody, so it cannot tell you.

**What counts:** someone reads or changes what they should not, signs in as someone else, gets a private note of another person,
runs code on the server, or stops it with little effort.

**What to know:**

- Whoever runs the server can read what it stores. [Who can read what](docs/privacy.md) says what that is.
- It needs HTTPS in front. Sign-ins and notes must not cross a network in plain text.
- The MyPi app has [its own page](https://github.com/Maitreyapatel/MyPi/blob/main/SECURITY.md) for this.
