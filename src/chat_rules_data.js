// Exported by BasalMind core (basaltribe/pod_chat_export.py). Do not edit: test/schema/chat_rules.test.js checks it against core's file.
export const CHAT_DATA = {
 "blocks": {
  "basalmind_said": "BASALMIND SAID",
  "bundle": "FROM BASALMIND",
  "context": "TRUE RIGHT NOW",
  "history": "EARLIER IN THIS CHAT",
  "memory": "YOUR NOTES IN THIS POD",
  "message": "THEIR MESSAGE NOW",
  "passages": "FROM THEIR JOURNAL AND PLANS"
 },
 "lines": {
  "ai": "Just so you know, I'm an AI, not a person.",
  "blocked": "I can't give you a good answer to that one. Try asking it another way.",
  "crisis": "If you are thinking about suicide or hurting yourself, call or text 988 now. In an emergency, call 911.",
  "emergency": "This may be an emergency. Call 911 now."
 },
 "patterns": {
  "actionClaim": "\\b(?:i(?:'|\u2019)?ve|i have(?! no)|i just|done[,!]? i)\\b[^.?!]{0,30}\\b(?:booked|ordered|scheduled|purchased|launched|started|set (?:it |this |that )?up|created|connected|added|checked|looked up|searched|pulled up|logged|tracked)\\b",
  "foundClaim": "\\b(?:i(?:'|\\u2019)ve|i have|i just|i)\\s+(?:just\\s+|also\\s+|already\\s+)?(?:found|pulled up|looked up|dug up|rounded up|tracked down|came across|turned up|searched (?:and|for))\\b(?!\\s+(?:that|it|this|out|myself|them helpful|it helpful|it useful)\\b)[^.?!]{0,50}?\\b(?:ideas?|recipes?|options?|stores?|results?|deals?|prices?|places|meals?|dinners?|lunch(?:es)?|breakfasts?|snacks?|spots?|ones|matches|picks|a few|some|several|\\d+|one|two|three)\\b|\\bhere(?:'|\\u2019)?s? (?:is |are )?(?:what|the \\w+ )?i (?:found|pulled up|looked up|came up with from)\\b|\\b(?:ideas?|recipes?|options?|stores?|results?|deals?|places|meals?|dinners?|ones)\\s+(?:that\\s+)?i(?:(?:'|\\u2019)ve| have| just)?\\s+(?:found|pulled up|looked up|dug up|tracked down)\\b",
  "futureAction": "\\b(?:i(?:'|\u2019)?ll|i will|i(?:'|\u2019)?m going to|i am going to|let me|i(?:'|\u2019)?ll go ahead and|i will go ahead and)\\s+(?:go ahead and |now |also |just )?(?:add|set|create|book|schedule|send|order|buy|remind|put|place|text|email|(?:save|log)\\b[^.?!]{0,25}\\b(?:to|in|into|on)\\b)",
  "inventedFlow": "\\b(?:i(?:'|\u2019)?d need|i need|you(?:'|\u2019)?ll need|we(?:'|\u2019)?ll need|need from you|to get started,? i)\\b[^.?!]{0,60}\\b(?:zip(?: code)?|nickname|passkey)\\b|\\b(?:set(?:ting)? up|guide you (?:through|on)|walk you through|start with)\\b[^.?!]{0,30}\\b(?:the |your |a )?passkey\\b|\\bpasskey\\b[^.?!]{0,40}\\b(?:so you can sign in|secure way to sign in)\\b",
  "lookupOffer": "\\b(?:would you like me to|want me to|shall i|let me|i can|i(?:'|\u2019)?ll|i will)\\s+(?:go ahead and )?(?:look|check|search|dig)\\b[^.?!]{0,12}\\b(?:that|it|this|those|them)\\b[^.?!]{0,10}\\b(?:up|out|for you)\\b",
  "lookupResult": "\\b(?:aren.?t|isn.?t|are not|is not|wasn.?t|weren.?t|not)\\s+(?:currently |actually |even )?(?:listed|in stock|showing up|on (?:the|their) (?:shelves|site))\\b|\\b(?:no results?|nothing|none)\\b[^.?!]{0,30}\\b(?:came up|came back|showed up|found|listed)\\b|\\b(?:didn.?t|did not|couldn.?t|could not|can.?t|cannot) (?:find|see|locate)\\b[^.?!]{0,40}\\b(?:at|in|on|from) (?:the|that|your|their)\\b[^.?!]{0,20}\\b(?:store|shelves|site|listing|inventory|results?)\\b",
  "navInvented": "\\b(?:settings|gear icon|preferences menu|profile tab|integrations (?:page|list|tab)|menu icon|hamburger)\\b",
  "servicePitch": "\\b(?:there(?:'|\u2019)?s|there is|check out|try out|sign up for)\\b[^.?!]{0,20}\\b(?:program|service|subscription|app|plan)\\b[^.?!]{0,20}\\b(?:called|named)\\b|\\bmeal (?:delivery|subscription|kit)s?\\b(?: service)?|\\bdelivery service\\b|\\bsubscription service\\b",
  "shoppingListOffer": "(?:^|[.?!])(?=[^.?!]*?(?:(?:add(?:ed|ing)?|put(?:ting)?|save|keep|start|make|create|build|jot|write)\\b[^.?!]{0,40}\\b(?:shopping|grocery) list|\\b(?:shopping|grocery) list\\b[^.?!]{0,30}\\b(?:for you|together)))(?:(?![^.?!]*(?:\\b(?:open|in|go to|from|under|tap|use|on)\\s+(?:the\\s+|your\\s+)?meals\\b|\\bbasalmind(?:'|\\u2019)?s own chat\\b|\\bask basalmind instead\\b))|(?=[^.?!]*\\b(?:i|me|my|we|us|let(?:'|\\u2019)?s)\\b))",
  "uiStep": "\\b(?:tap|tapping|press|pressing|click|clicking|hit|hitting)\\b[^.?!]{0,15}\\b(?:connect|the button|the link|the icon)\\b|\\bconnect button\\b"
 },
 "sentinel": "CRISIS_DETECTED"
};
