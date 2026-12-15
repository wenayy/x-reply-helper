# X Reply Helper

Chrome extension that makes replying on X faster and better aimed.

- **Feed filter**: by account size (pick several ranges), post age, who (mutuals, followers…), and a max number of replies per person per day. Filtered posts are removed from X's feed data before it renders, so there are no gaps.
- **Topics**: AI labels each feed batch (AI/tech, fun, other) and drops politics, TV serials and outrage.
- **🔥 Rising**: views per minute; rising posts sort to the top of each batch.
- **Pill under each name**: followers, follow status, views, age, replies you made today.
- **✨ Reply**: AI reads the post (text, images, quoted post, author bio) and suggests 3 replies in your voice. You pick one, edit, and press Post yourself. Nothing is posted automatically.

## Install
1. `cp keys.example.js keys.js` and add free keys (Groq, Gemini, OpenRouter), or add them later in the panel.
2. Open `chrome://extensions`, turn on Developer mode, click **Load unpacked**, pick this folder.
3. Open x.com. The X Helper panel is at the bottom right.

Providers fall back automatically: Groq → Gemini → OpenRouter. Posts with images go to Gemini first because it can see them.

X changes its site often; if badges stop showing, the selectors in `page.js` need updating.
