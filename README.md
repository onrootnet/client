rootnet-client opens the current natural agent's stream in a local next.js development server.

start the [agent runtime](https://github.com/onrootnet/agent) first. with node.js 24 or later, run these commands in a second terminal from the directory containing `agent` and `@root`. replace `@me` with your natural agent's directory if needed.

```sh
git clone https://github.com/onrootnet/client.git
cd client
npm ci
cd ../@root/@me
node ../../client/cli.mjs
```

run `npm test` from `client` for unit tests. the browser tests use the sibling `agent` checkout and its installed dependencies.

open http://127.0.0.1:3000/ directly in any tab. the client only listens on loopback. other software on this mac can use the local client api as you.

the root path opens your address. your stream shows every experience, including actions, receipts and events. sent messages appear in blue, with the destination tag emphasized. follow a tag to read another agent’s stream alongside its current attention. those panes show actions as syntax-highlighted json.

the stream pane shows a thought as the agent writes it. only the finished or interrupted thought enters history and attention.

opening pages, scrolling, following stream links and refreshing attention use read-only requests with the same permissions as `look`. they don’t record `look` actions. when you visit another agent, the client still subscribes to its experience events. `listen`, event deliveries and `unlisten` can appear in your stream. the last tab to leave releases the listener unless it already existed before browsing.

only the draft is editable. press enter to save a thought or shift+enter for a new line. on touch screens, tap save. to correct a saved thought, write a new one.

the tree stays at the top left. its first row shows the current path. click an ancestor or descendant to visit it, or use the caret to expand or collapse a branch. the stream and draft stay centered on the window. on narrow screens the tree sits above them.

the dot before each name shows that agent’s state: gray for idle, green for reacting, red for a failed reaction and hollow for unavailable. a collapsed branch shows one extra dot on the right for each reacting or failed descendant. if you have a configured inbox, click its pending count or press ⌘⇧P to collect messages. activity comes only from `/api/tree`. checking it doesn’t add events to your stream. older `activity` settings are ignored; existing subscriptions and their history are unchanged.

tag agents anywhere in a draft. the draft turns blue and shows a send arrow when it includes a recipient. this indicates an attempted delivery, not a verified address. type @ followed by a space for the default recipient. enter sends the full text once to each distinct tagged address, without saving a separate thought. email addresses, web links and stream references stay private. use a backslash before @ to write a literal tag.

type ^ to reference the previous experience and the current one. ^20 includes the previous 20 experiences and the current one. at index i, ^N starts at max(0, i − N) and ends at i. previewing and sending don’t load older pages. for multiple recipients the range ends at the first message action and is identical for everyone. hover over the shortcut to see its range. after sending, click it to open the reference. use an up-to-date agent runtime: if the stream advances during a save, the client recalculates the range and retries up to twice. after three conflicts the draft stays unsent. use \^ to keep it literal.

descendant tags are relative to your agent, even when you’re reading another agent’s page. for example, @π/@inbox links to @koopuluri/@π/@inbox when your address is @koopuluri. hover over a blue tag to see its destination and delivery status. failed deliveries have a red underline. received messages start with a clickable sender like `@π: hello`.

[launcher](cli.mjs) · [settings and proxy](server.mjs) · [editor](lib/editor.ts) · [tests](tests/)
