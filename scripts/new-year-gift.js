'use strict';

/*
 * NEW YEAR GIFT, RefBoard 2.6.0 only: who gets it, and when.
 *
 * A one-time thank-you for people who already had RefBoard: a gift box on Home
 * after updating, with a note and a small game inside. It belongs to exactly
 * one version. In any other version giftStateFor answers null and nothing of it
 * loads, and test-new-year-gift.mjs fails the tests of the next release until
 * the code is taken out, listing every place it lives.
 *
 * main.js keeps the state in whats-new.json as `newYearGift`:
 *   wrapped  the box waits in the middle of Home
 *   tucked   put aside unopened; it waits in Home's corner
 *   opened   seen; the corner starts the game again
 */

const GIFT_VERSION = '2.6.0';
const GIFT_STATES = ['wrapped', 'tucked', 'opened'];

/** The gift's state in this version, or null when there is no gift. */
function giftStateFor(store, version) {
  const gift = store?.newYearGift;
  if (version !== GIFT_VERSION || gift?.version !== GIFT_VERSION) return null;
  return GIFT_STATES.includes(gift.state) ? gift.state : null;
}

/** The store after a launch, or null when it does not change. `followsUpdate`
    says this launch comes after an update: a fresh install gets no gift. */
function storeWithGift(store, version, followsUpdate) {
  if (version !== GIFT_VERSION || !followsUpdate || giftStateFor(store, version)) return null;
  return { ...store, newYearGift: { version, state: 'wrapped' } };
}

/** The store once the gift has moved on, or null when that is not a step
    forward: an opened gift is never wrapped again. */
function storeAfterGift(store, version, state) {
  const now = giftStateFor(store, version);
  if (!now || GIFT_STATES.indexOf(state) <= GIFT_STATES.indexOf(now)) return null;
  return { ...store, newYearGift: { version, state } };
}

module.exports = { GIFT_VERSION, giftStateFor, storeWithGift, storeAfterGift };
