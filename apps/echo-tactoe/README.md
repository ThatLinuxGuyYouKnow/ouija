# Echo Tac Toe

Tic-tac-toe for two phones, played by sound. No internet, no Bluetooth, no pairing.
When you tap a cell, your phone plays a short run of tones (about one second). The other phone's
microphone hears it, decodes the move, plays a quick "heard you" tone sequence back, and it is
their turn.

## Play

1. `node build.mjs`, then serve this folder (`python3 -m http.server 8080`) and open it on both phones.
   Microphone access needs `localhost` or `https`. Install it as a PWA once while online; after that
   it works with no network at all.
2. Put the phones about a metre apart, volume up, in a quiet room.
3. One player taps **Host** (X, moves first). The other taps **Join**.

## How it is built

| Layer | File | What it does |
|---|---|---|
| `@ouija/transports` | `packages/transports/src/acoustic.ts` | `AcousticTransport`: a `Transport` over speaker and microphone. 16-tone MFSK, 4 bits per 40 ms symbol (about 100 bit/s), Goertzel detection, CRC-16 per packet. The device sits behind `AcousticIO`, so tests run with no audio hardware (`acousticPair`). |
| `@ouija/sync` | `frame` | Frames are the unit the transport carries. |
| app | `src/session.ts` | INVITE / ACCEPT / MOVE / ACK messages, resent until answered. Speaks only through `Transport`. |
| app | `src/game.ts` | Pure rules. |
| app | `src/app/*` | WebAudio device and the screen. |

## Honest limits

- Half duplex: a phone mutes its microphone while it plays, so players take turns (the game is turn-based anyway).
- Needs a fairly quiet room and phones within a couple of metres. Lost sounds are repeated every 3.5 s, up to 6 times, then the app says the other phone stopped answering.
- Echo cancellation and noise suppression are turned off for the microphone. Some phones and browsers ignore that setting, which can make the other phone's tones unreadable.
- Moves are not signed. Anyone who can play a sound near a phone can send a move, so this is not tamper-evident. It claims none of the Ouija guarantees.
- Only tested end to end in Node with a simulated room (silence, noise, dropped sounds). Not yet measured on real phones.
