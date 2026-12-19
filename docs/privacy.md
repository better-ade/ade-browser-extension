# ADE Browser privacy policy

ADE Browser is an extension for Chrome and Brave. It lets an ADE agent read and act in one tab you share. This policy
covers the extension, and says plainly where what it reads can go next. Last changed 2026-12-19.

## What it reads
Only a tab you share, only while it is shared, and only on the sites you allowed for that folder. When your ADE agent
asks, ADE Browser reads that tab's:
- text;
- structure: the page's accessibility tree, such as its headings, links and buttons;
- screenshots, taken when the agent asks for one.

A page can embed frames from other sites, such as ads or videos. A screenshot shows them, and the page's text and
structure can include them.

It also reads the shared tab's address, to check it against the sites you allowed, and tells the ADE hub its site when
you share it. The store counts this as web history; ADE Browser keeps none. When you click its button, the popup reads
the address of the tab you are on, to show its site; that stays in the browser unless you share the tab.

The browser's debugger bar ("started debugging this browser") shows the whole time a tab is shared. Cancel on that
bar, Stop in the popup, closing the tab or locking the screen ends the share.

## Where it goes
ADE Browser sends what it reads only to the ADE hub on the same computer, over the browser's native messaging. It has
no other way out.

Your ADE agent works with what the hub hands it. The agent may send it to the AI model service you set up in ADE (for
example Anthropic), under your own account and that service's terms. Share a page only if you are willing for your
agent and that service to see it.

## What it keeps
Only the list of sites you allowed for each folder, in the browser's local storage on your computer. Removing a site
in the popup deletes it from the list; removing the extension deletes the list.

## What it never does
- It never sends anything to a server of ours. We run no server for it.
- It keeps no browsing history.
- It does not sell or share your data.
- It never reads a tab you did not share, and the share pauses when the shared tab leaves your allowed sites.

## Contact
Questions and reports: https://github.com/better-ade/ade-browser-extension/issues
