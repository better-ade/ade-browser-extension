# ADE Browser privacy policy

ADE Browser is an extension for Chrome and Brave. It lets an ADE agent read and act in a tab you share, in a tab ADE
Browser opens itself for a folder you always allow (see "Always allow" below) and, in automation mode, in tabs your agent
opens itself. This policy covers the extension, and says plainly where what it reads can go next. Last changed 2026-12-31.

## What it reads
Only a tab you share, only while it is shared, and only on the sites you allowed for that folder, or on any site while you
have "any site" or automation mode switched on for it (see below). For a folder you always allow, the tab that ADE
Browser opens for it counts as shared, with no click from you. In automation mode it also reads the tabs your agent
opened itself. When your ADE agent asks, ADE Browser reads that tab's:
- text;
- structure: the page's accessibility tree, such as its headings, links and buttons;
- screenshots, taken when the agent asks for one.

A page can embed frames from other sites, such as ads or videos. A screenshot shows them, and the page's text and
structure can include them.

It also reads the shared tab's address, to check it against the sites you allowed (with "any site" or automation mode
on, to check it is http or https), and tells the ADE hub its site when
it is shared. The store counts this as web history; ADE Browser keeps none. When you click its button, the popup reads
the address of the tab you are on, to show its site; that stays in the browser unless you share the tab.

While a tab is shared, Chrome also reports that tab's requests to the extension. That comes with the setting that stops a
site's service worker from getting round your allowed sites. ADE Browser discards these reports unread: it keeps none and
sends none.

The browser's debugger bar ("started debugging this browser") shows the whole time a tab is shared. Cancel on that
bar, Stop in the popup, closing the tab or locking the screen ends the share. In automation mode, locking the screen does
not end it.

## What you see
While a tab is shared, ADE Browser draws on the page a blue border, the label "ADE agent is using this tab", and your
agent's pointer, which goes where it clicks. Only on sites you allowed. They take no clicks and are not in what your agent
reads or its screenshots. They go when the share ends; if the browser cuts ADE Browser off first, within about 6 seconds,
or a little later in a tab you are not looking at. The page can see that they are there, so a site can know that an agent
is using it. A page could also draw the same, so trust the badge and the browser's bar, not the drawing.

The tabs that ADE Browser or your agent opened are kept in a tab group, and leave it when the share ends. Your own tabs
and groups are never moved or changed. The group is named ADE only if you allow it: the button for that in the popup
makes the browser ask you for one more permission, "View and manage your tab groups".

## Where it goes
ADE Browser sends what it reads only to the ADE hub on the same computer, over the browser's native messaging. It has
no other way out.

Your ADE agent works with what the hub hands it. The agent may send it to the AI model service you set up in ADE (for
example Anthropic), under your own account and that service's terms. Share a page only if you are willing for your
agent and that service to see it.

## What it keeps
Only the list of sites you allowed for each folder, which folders you switched "any site" on for, which you switched
automation mode on for, which folders you always allow, and which of those you stopped, in the browser's local storage on
your computer. Removing a site in the popup deletes it from the list, switching a setting off deletes it, and removing the
extension deletes them all. Until the browser closes, it also keeps the number of the tab it opened itself, so that it can
close it, and of the tabs it put in a tab group, so that it can take them out.

## What it never does
- It never sends anything to a server of ours. We run no server for it.
- It keeps no browsing history.
- It does not sell or share your data.
- It never reads a tab you opened and did not share. The only other tabs it reads are the one it opens itself for a folder
  you always allow and, while automation mode is on, those your agent opened itself.

## What a shared tab can open
While you share a tab, it can open only the sites you allowed; the browser blocks any other. For a few seconds after your
agent acts, new tabs are held to the same list, and a tab the shared page opens is closed. Stop the share to go elsewhere.

**Any site.** The popup has a switch for each folder, "Allow any site for" that folder. It is off until you switch it
on. While it is on, your list and the browser's block don't limit that folder's shared tab: it can open, and your agent
can read and act on, any http or https site, including ones you are signed in to. A page's own text could then steer the
agent to such a site, so watch the tab and press Stop if it goes somewhere you don't want. It stays on, for later shares
too, until you switch it off; switching it off takes effect at once. The share code, Stop, the idle and lock ending, and
the refusal to type passwords are the same either way.

**Automation mode.** A second switch for each folder, off until you switch it on. While it is on, your agent can open,
switch and close its own tabs on any http or https site, including ones you are signed in to, and read and act in them
and in the shared tab without asking you before each click or key. Locking the screen or being away does not end the
share. It never types into a password field, and it does not reach your other tabs. A page's own text could steer the
agent, so switch it on only for work you are willing to leave to your agent. Stop, or Cancel on the debugger bar,
switches it off and ends the share.

## Always allow
The popup has a switch for each folder, "Always allow" that folder. It is off until you switch it on. While it is on, and
an agent session of that folder waits, ADE Browser opens a new background tab on the first site you allowed for the folder
and shares it, with no click from you. It opens nothing for a folder with no allowed site or while another tab is
shared. It never takes a tab you opened.

While the screen is locked or after five idle minutes it opens nothing, unless automation mode is on for that folder.
With automation mode on too, any agent session of that folder can get a tab and work in it, signed in as you, on any
http or https site, while you are away or the screen is locked. So switch both on for a folder only if you accept that.

ADE Browser attaches the browser's debugger to the new tab first, then reads the tab's address to check it. Until that
check passes, nothing is shared and your agent can't read or act in the tab. If the tab is on a site you did not allow, it is
closed and not shared. While "any site" or automation mode is on for the folder, any http or https site counts as allowed.
The popup says when a tab was not shared, and why.

What you give up:
- There is no code to check: any agent session of that folder that your ADE hub names gets a tab.
- You don't start each share. Your agent can use every site on that folder's list, signed in as you, when you are not
  looking.
- A tab can be shared that you did not pick.
- With automation mode on too, all of this can happen while you are away.

Stop, Cancel on the browser's bar or closing that tab ends the share, and nothing opens for the folder until you press
"Resume" in the popup, share a tab with it yourself, or switch "Always allow" on again. Another folder you always allow
can then get its own tab. When a locked screen or idle minutes
ended the share, a new tab opens once you are back. With "any site" or
automation mode on too, your agent can go on from that tab to any site.

ADE Browser closes the tab it opened when the share ends, **even if you are using that tab** then, so don't keep your own
work in it. To keep the tab, share it yourself while it is still opening. The tab can stay open, no longer shared, when:
- the page asks before it closes ("Leave site?") and you stay;
- the browser refuses to close it, for example while you drag a tab; ADE Browser tries a few more times, then leaves it
  until the extension next starts;
- the browser restarts, or the extension is updated or restarts at the wrong moment.

## What the browser's block does not cover
This is about what the tab opens, not every byte that leaves it:
- A page you allowed still loads its own images, scripts and frames, from any site, as it does without ADE Browser.
- A link can still open another site inside a frame of the page.
- A tab that was already open is not held, even one the shared page opened. If the page still controls that tab, a
  click by your agent can send it to another site.
- If the shared page opens a new tab on a site that has a service worker, that worker can still make one request before
  the tab is closed.
- The browser may connect to a site before the block stops the request. The site then sees a connection, not the page's
  address or anything you typed.

## Contact
Questions and reports: https://github.com/better-ade/ade-browser-extension/issues
