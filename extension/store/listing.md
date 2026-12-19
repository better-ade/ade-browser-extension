# ADE Browser: Chrome Web Store listing

For the owner: upload the zip from bin/pack as a draft first, which gives the store id; press Submit only once BX5 and
BX6 (reading and acting) are merged.

The text for the store's dashboard (story BX11). Brave installs from the same listing, as "Add to Brave". The summary
is also the manifest's description, which the store shows from the package.

## Summary
Lets your ADE agent read and act in one tab you share, on sites you allow. It needs ADE running on the same computer.

## Description
ADE Browser lets an ADE agent use one tab in your own Chrome or Brave while you watch.

It does nothing without ADE on the same computer. It talks only to the ADE hub there, over native messaging; without
ADE there is nothing for it to connect to.

It works only in a tab you share:
- When your agent needs a browser, it asks for a tab and shows a short code. Open ADE Browser's popup on the tab, check
  the code, and share it.
- You allow each site for each folder. If the shared tab moves to a site you did not allow, the share pauses.
- While a tab is shared, the button's badge reads ADE and the browser shows its "started debugging this browser" bar.
- Stop in the popup ends the share at once. So do closing the tab, Cancel on the browser's bar and locking the screen.
  Five idle minutes end it too.

While a tab is shared, your agent can read its text, its structure and screenshots, and act in it on the sites you
allowed. ADE Browser sends what it reads only to the ADE hub on your computer. Your agent may then send it to the AI
model service you set up in ADE, under your own account.

ADE Browser is open source: https://github.com/better-ade/ade-browser-extension

## Single purpose
Let an ADE agent read and act only in a tab you share, on sites you allow, in your own Chrome or Brave. It does nothing without ADE on the same computer.

## Permission justifications
ADE Browser asks for no host permissions and has no content scripts.

### debugger
To read and act in the one tab you share, ADE Browser attaches the browser's debugger to that tab only, after you
press Share. Every call goes through a fixed list of allowed methods, and each command is checked against the sites you
allowed. The browser shows its "started debugging this browser" bar the whole time; Cancel there ends the share.

### storage
To keep the list of sites you allowed for each folder, in the browser's local storage on your computer. Nothing else is
stored, and only the popup changes the list.

### nativeMessaging
To talk to the ADE hub on the same computer, through the native messaging host ADE installs. This is the only place ADE
Browser sends anything. Without ADE there is nothing to connect to, and the extension does nothing.

### activeTab
To read the address of the tab you clicked ADE Browser's button on, so the popup can show its site and offer to allow
or share it. It gives no access to any other tab.

### idle
To end the share when the screen locks or the computer has been idle for five minutes, so an agent does not keep a tab
while you are away.

## Remote code
No. All of ADE Browser's code is in the package. It loads no code from elsewhere and runs no code it is sent.

## Privacy practices
Data usage, one answer for each kind of data the dashboard lists:
- Website content: Yes. The text, structure and screenshots of the one tab you share, on sites you allowed, read when
  your ADE agent asks.
- Web history: Yes. The shared tab's address, read to check it against the sites you allowed; its site goes to the ADE
  hub with the share. It keeps no history and reads no other tab's address.
- User activity: No. It does not watch your clicks, keys, scrolling or network traffic.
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
