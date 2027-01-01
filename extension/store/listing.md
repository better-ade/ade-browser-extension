# ADE Browser: Chrome Web Store listing

For the owner: upload today's zip as a draft only, to get the store id; do not Submit it. After BX5, BX6 (reading and
acting) and the hub's item 5 of story BX11 (the store id) are merged, run bin/pack on main, upload that zip to the
draft, check the test instructions below against ADE, then Submit.
That first draft is done. For each later release: bin/pack on main, upload that zip, copy over the texts and pictures
that changed, check the test instructions again, then Submit.

The text for the store's dashboard (story BX11). Brave installs from the same listing, as "Add to Brave". The summary
is also the manifest's description, which the store shows from the package.

## Summary
Lets your ADE agent use, on sites you allow, one tab you share or its own for a folder you always allow. Needs ADE on this computer.

## Description
ADE Browser lets an ADE agent use a tab in your own Chrome or Brave.

It does nothing without ADE on the same computer. It talks only to the ADE hub there, over native messaging; without
ADE there is nothing for it to connect to.

It works only in a tab you share, unless you switch on automation mode or "Always allow" for a folder (below):
- When your agent needs a browser, it asks for a tab and shows a short code. Open ADE Browser's popup on the tab, check
  the code, and share it.
- You allow each site for each folder. While a tab is shared, it can open only those sites. Stop the share to go
  elsewhere. A tab that was already open is not held, even one the shared page opened: a click can send that one to
  another site.
- The one exception is "any site", a switch in the popup for one folder. It is off until you switch it on. While it is
  on, that folder's shared tab can open, and your agent can read and act on, any http or https site, including ones you
  are signed in to. It stays on until you switch it off.
- The second is "automation mode", also a switch in the popup for one folder, off until you switch it on. While it is
  on, your agent can open, switch and close its own tabs on any http or https site, signed in as you, without asking
  before each click or key, and locking the screen or being away does not end the share. It never types into a password
  field. It works only in the tab you shared and the tabs it opened itself. Stop switches it off and ends the share.
- The third is "Always allow", also a switch in the popup for one folder, off until you switch it on. While it is on, any
  agent session of that folder gets a new background tab on the first site you allowed for it, with no click and no code
  to check, signed in as you on the sites you allowed for that folder (on any http or https site, while "any site" or
  automation mode is on for it too). It never takes a tab you opened, and opens nothing for a folder with no allowed site.
  While you are away it opens nothing either, unless automation mode is on for that folder. With automation mode on too,
  your agent can get a tab and work in it, signed in as you, while you are away or the screen is locked. It closes its tab when the share ends, even if you are using that tab; a tab can stay open if the
  page asks before it closes, or if the browser or the extension restarts. After you press Stop, or close
  that tab, nothing opens for that folder until you press "Resume", share a tab with it yourself or switch it on again.
  Another folder you always allow can then get its own tab.
- While a tab is shared, the button's badge reads ADE and the browser shows its "started debugging this browser" bar.
- On the page itself you see a blue border, the label "ADE agent is using this tab", and your agent's own pointer, which
  goes where it clicks. They take no clicks and are not in what your agent reads or its screenshots. The page can see
  that they are there, and could draw the same: the badge and the browser's bar are the proof.
- Tabs that ADE Browser or your agent opens are kept in a tab group, and leave it when the share ends. Your own tabs and
  groups are never moved. The group is named ADE only if you allow that, with a button in the popup.
- Stop in the popup ends the share at once. So do closing the tab, Cancel on the browser's bar and, outside automation
  mode, locking the screen or five idle minutes.

While a tab is shared, your agent can read its text, its structure and screenshots, and act in it on the sites you
allowed, or on any site while "any site" or automation mode is on for that folder.
ADE Browser sends what it reads only to the ADE hub on your computer. Your agent may then send it to the AI model service you set up in ADE, under your own account.

ADE Browser is open source: https://github.com/better-ade/ade-browser-extension

## Test instructions
ADE Browser does nothing on its own: it needs ADE running on the same computer.
1. Install ADE from https://github.com/better-ade/ade-cli (one line in its README), then run `ade setup` to make a hub.
2. In the hub, run `bin/browser extension install`. It puts ADE's native messaging host in place for Chrome and Brave.
3. Start an agent session in ADE and ask the agent to open a site, for example https://example.com, in the browser. It
   asks for a tab and shows a short code.
4. Open that site in a tab, click the ADE Browser button, and check that the code
   matches the one in the agent's message.
5. Press "Allow https://example.com for <folder> and share this tab". The badge reads ADE, the browser shows its
   debugging bar, and the agent can read and act in that tab. Next time, on a site already allowed, the button reads
   "Share this tab with <folder>".
6. Press Stop in the popup to end the share.

## Single purpose
Let an ADE agent read and act only in a tab you share, on sites you allow, in your own Chrome or Brave. For a folder you always allow, it opens and shares a tab of its own, with no click; while you switch automation mode on, the agent also works in tabs it opens itself, on any http or https site. It does nothing without ADE on the same computer.

## Permission justifications
ADE Browser asks for no host permissions and has no content scripts.

### debugger
To read and act in the one tab you share, ADE Browser attaches the browser's debugger to that tab, after you
press a button that says it shares the tab; for a folder you switched "Always allow" on for, to a new tab it opens
itself; and, while you have automation mode on for that folder, to the tabs your agent opens itself. It attaches to no
other tab. The tab opened for a folder you always allow is attached first, then the debugger is used to check that it is
on a site you allowed (any http or https site, while "any site" or automation mode is on for that folder); only then is
it shared and can the agent act in it. If the check fails, the tab is closed. Every call goes through a fixed list of
allowed methods, and each command is checked against the sites you allowed (or, while you have "any site" or automation
mode switched on for that folder, checked to be http or https). The browser shows its "started debugging this browser" bar
the whole time; Cancel there ends the share.

While a tab is shared, it also draws a border, a label and the agent's pointer in it, with fixed code that is part of the
extension, so that you see what the agent does.

### storage
To keep the list of sites you allowed for each folder, in the browser's local storage on your computer. It also
stores, for each folder, whether you switched "any site", automation mode or "Always allow" on, and whether you stopped a
folder you always allow; only you change these, in the popup or by ending a share. Until the browser closes it keeps the
number of the tab it opened itself, to close it, and of the tabs it put in a tab group, to take them out.

### tabGroups
Optional: asked for only when you press "Name the agent's tab group ADE" in the popup. It gives the tab group that holds
the tabs ADE Browser or your agent opened the name ADE and a colour, so you can tell them from your own. It reads and
changes no other group. Without it the group has no name, and everything else works the same.

### nativeMessaging
To talk to the ADE hub on the same computer, through the native messaging host ADE installs. This is the only place ADE
Browser sends anything. Without ADE there is nothing to connect to, and the extension does nothing.

### activeTab
To read the address of the tab you clicked ADE Browser's button on, so the popup can show its site and offer to allow
or share it. It gives no access to any other tab. The tab opened for a folder you always allow does not use it.

### idle
To end the share when the screen locks or the computer has been idle for five minutes, so an agent does not keep a tab
while you are away, and to open a tab for a folder you always allow only while you are at the computer. Automation mode,
which you switch on yourself, keeps the share running through both, and lets a folder you always allow get its tab then.

### declarativeNetRequest
To keep the shared tab on the sites you allowed. While you share a tab, the browser blocks that tab from opening any
other site. For a few seconds after your agent acts, new tabs are held to the same list. The rules are removed when the
share ends. They do not stop a page's own images, frames and scripts, or one request that a site's service worker makes
for a new tab, which is then closed. A tab that was already open is not held, even one the shared page opened.
While you have "any site" or automation mode switched on for the folder, no rules are set; a tab the shared page opens
after an agent's act is still closed.

## Remote code
No. All of ADE Browser's code is in the package. It loads no code from elsewhere and runs no code it is sent.

## Privacy practices
Data usage, one answer for each kind of data the dashboard lists:
- Website content: Yes. The text, structure and screenshots of the one tab you share, or of the tab opened for a folder
  you always allow, on sites you allowed (any site, including ones you are signed in to, while you have "any site" or
  automation mode switched on for the folder, and in automation mode also of tabs your agent opened itself), read when
  your ADE agent
  asks. A screenshot also shows any frames the page embeds from other sites.
- Web history: Yes. The shared tab's address, read to check it against the sites you allowed (or, with "any site" or automation mode on, to check it is http or https); its site goes to the ADE
  hub with the share. In automation mode the same holds for the tabs your agent opened, and it can list their sites. It
  keeps no history and reads no other tab's address, except that of the tab you are on when you open the popup, to name its site there.
- User activity: No. It does not watch your clicks, keys or scrolling. While a tab is shared, Chrome reports that tab's
  requests to the extension, because the setting that stops a site's service worker from getting round the list needs
  it. ADE Browser discards these reports unread: it keeps none and sends none.
- Personally identifiable information: No, not as such. If a page you share shows it, it is part of that page's
  website content.
- Health information: No, not as such; as above.
- Financial and payment information: No, not as such; as above.
- Authentication information: No, not as such; as above.
- Personal communications: No, not as such; as above.
- Location: No.

Where it goes: only to the ADE hub on the same computer, over native messaging. Your ADE agent may then send what it
reads to the AI model service you set up in ADE (for example Anthropic), under your own account and that service's
terms. ADE Browser never sends anything to a server of ours, keeps no browsing history, and does not sell or share data.

The three statements to certify:
- I do not sell or transfer user data to third parties, outside of the approved use cases.
- I do not use or transfer user data for purposes that are unrelated to my item's single purpose.
- I do not use or transfer user data to determine creditworthiness or for lending purposes.

## Privacy policy
https://github.com/better-ade/ade-browser-extension/blob/main/docs/privacy.md
