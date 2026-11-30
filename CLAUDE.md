# Calling me (lamp relay)

I have Bluetooth RGBW lamps by my desk. When you genuinely need me, you can call me with them, even from a cloud session.

## How to call

Add the `call` label to issue 3xNEI/S01n#1:

```bash
gh api repos/3xNEI/S01n/issues/1/labels -f 'labels[]=call'
```

A listener on the computer next to the lamps checks that issue about every 20 seconds. When it sees the label, it flashes the lamps and removes the label. If the label is still there, a call is already pending, so don't add it again.

Also send a push notification with the reason, if you have that tool. The lamps only say "come back"; the notification says why.

## When to call

Call only when I'd want to know now:

- You're blocked on a decision only I can make.
- A long task finished, or failed, while I was probably away.
- I asked you to call me.

Don't call for routine progress, or when I'm clearly still in the conversation.

## Rules

- Never comment on issue #1. Comments send emails; labels don't.
- Never close issue #1 or delete the `call` label.
