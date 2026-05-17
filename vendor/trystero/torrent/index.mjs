import { createRelayManager, createStrategy, entries, fromJson, genId, getRelays, keys, libName, makeSocket, pauseRelayReconnection, resumeRelayReconnection, selfId, sha1, toJson } from "../core/index.mjs";
//#region src/index.ts
const relayManager = createRelayManager((client) => client.socket);
const topicToInfoHash = {};
const infoHashToTopic = {};
const announceIntervals = relayManager.scoped();
const announceFns = relayManager.scoped();
const subscriptionTokens = relayManager.scoped();
const trackerAnnounceMs = {};
const handledSignals = {};
const msgHandlers = relayManager.scoped();
const roomOutstandingOffers = {};
const roomOfferGenerationPromises = {};
const roomSubscriberCounts = {};
const trackerAction = "announce";
const hashLimit = 20;
const offerPoolSize = 3;
const defaultAnnounceMs = 1e4;
const maxAnnounceMs = 2e4;
const offerRetentionMs = 12e4;
const signalDedupeWindowMs = 4e3;
const defaultRedundancy = 3;
const getInfoHash = async (topic) => {
	if (topicToInfoHash[topic]) return topicToInfoHash[topic];
	const hash = (await sha1(topic)).slice(0, hashLimit);
	topicToInfoHash[topic] = hash;
	infoHashToTopic[hash] = topic;
	return hash;
};
const send = async (client, topic, payload) => client.send(toJson({
	action: trackerAction,
	info_hash: await getInfoHash(topic),
	peer_id: selfId,
	...payload
}));
const warn = (url, msg, didFail = false) => console.warn(`${libName}: torrent tracker ${didFail ? "failure" : "warning"} from ${url} - ${msg}`);
const getRoomOutstandingOffers = (rootTopic) => roomOutstandingOffers[rootTopic] ??= {};
const deleteRoomOfferBookkeeping = (rootTopic) => {
	delete roomOutstandingOffers[rootTopic];
	delete roomOfferGenerationPromises[rootTopic];
};
const claimOutstandingOffer = (rootTopic, offerId) => {
	const outstandingOffers = roomOutstandingOffers[rootTopic];
	const offer = outstandingOffers?.[offerId];
	if (!offer) return;
	delete outstandingOffers[offerId];
	offer.claim?.();
	if (!keys(outstandingOffers).length && !roomSubscriberCounts[rootTopic]) deleteRoomOfferBookkeeping(rootTopic);
	return offer;
};
const reclaimOutstandingOffer = (rootTopic, offerId) => {
	const outstandingOffers = roomOutstandingOffers[rootTopic];
	const offer = outstandingOffers?.[offerId];
	if (!offer) return;
	delete outstandingOffers[offerId];
	offer.reclaim?.();
	if (!keys(outstandingOffers).length && !roomSubscriberCounts[rootTopic]) deleteRoomOfferBookkeeping(rootTopic);
};
const reclaimAllOutstandingOffers = (rootTopic) => {
	keys(getRoomOutstandingOffers(rootTopic)).forEach((offerId) => reclaimOutstandingOffer(rootTopic, offerId));
	deleteRoomOfferBookkeeping(rootTopic);
};
const pruneOutstandingOffers = (rootTopic) => {
	const now = Date.now();
	entries(getRoomOutstandingOffers(rootTopic)).forEach(([offerId, offer]) => {
		if (now - offer.createdAt > offerRetentionMs) reclaimOutstandingOffer(rootTopic, offerId);
	});
};
const ensureOutstandingOffers = async (rootTopic, getOffers) => {
	while (roomOfferGenerationPromises[rootTopic]) await roomOfferGenerationPromises[rootTopic];
	const nextPromise = (async () => {
		pruneOutstandingOffers(rootTopic);
		const outstandingOffers = getRoomOutstandingOffers(rootTopic);
		const outstandingCount = keys(outstandingOffers).length;
		const missingOffers = Math.max(0, offerPoolSize - outstandingCount);
		if (missingOffers > 0) (await getOffers(missingOffers)).forEach((peerAndOffer) => {
			outstandingOffers[genId(hashLimit)] = {
				...peerAndOffer,
				createdAt: Date.now()
			};
		});
	})().finally(() => {
		if (roomOfferGenerationPromises[rootTopic] === nextPromise) delete roomOfferGenerationPromises[rootTopic];
	});
	roomOfferGenerationPromises[rootTopic] = nextPromise;
	await nextPromise;
	return getRoomOutstandingOffers(rootTopic);
};
const joinRoomStrategy = createStrategy({
	init: (config) => getRelays(config, defaultRelayUrls, defaultRedundancy).map((rawUrl) => {
		const client = relayManager.register(rawUrl, makeSocket(rawUrl, (rawData) => {
			const data = fromJson(rawData);
			const errMsg = data["failure reason"];
			const warnMsg = data["warning message"];
			const { interval } = data;
			const topic = data.info_hash ? infoHashToTopic[data.info_hash] : void 0;
			if (errMsg) {
				warn(client.url, errMsg, true);
				return;
			}
			if (warnMsg) warn(client.url, warnMsg);
			if (interval && interval * 1e3 > (trackerAnnounceMs[client.url] ?? defaultAnnounceMs) && topic && announceFns.forKey(rawUrl)[topic]) {
				const nextInterval = Math.min(interval * 1e3, maxAnnounceMs);
				const relayIntervals = announceIntervals.forKey(rawUrl);
				const relayFns = announceFns.forKey(rawUrl);
				if (relayIntervals[topic]) clearInterval(relayIntervals[topic]);
				trackerAnnounceMs[client.url] = nextInterval;
				const relayFn = relayFns[topic];
				if (relayFn) relayIntervals[topic] = setInterval(() => {
					relayFn();
				}, nextInterval);
			}
			if ((data.offer || data.answer) && topic && data.offer_id) {
				if (data.peer_id === selfId) return;
				const signalKey = `${topic}:${data.offer ? "offer" : "answer"}:${data.offer_id}:${data.peer_id ?? ""}`;
				const nowMs = Date.now();
				const lastHandledMs = handledSignals[signalKey];
				if (typeof lastHandledMs === "number" && nowMs - lastHandledMs < signalDedupeWindowMs) return;
				handledSignals[signalKey] = nowMs;
				entries(handledSignals).forEach(([key, handledAtMs]) => {
					if (nowMs - handledAtMs > signalDedupeWindowMs * 6) delete handledSignals[key];
				});
				msgHandlers.forKey(rawUrl)[topic]?.(data);
			}
		}));
		return client.ready;
	}),
	subscribe: (client, rootTopic, _, onMessage, getOffers) => {
		const handlers = msgHandlers.forRelay(client);
		const relayFns = announceFns.forRelay(client);
		const relayIntervals = announceIntervals.forRelay(client);
		const activeTokens = subscriptionTokens.forRelay(client);
		const subscriptionToken = Symbol(rootTopic);
		activeTokens[rootTopic] = subscriptionToken;
		roomSubscriberCounts[rootTopic] = (roomSubscriberCounts[rootTopic] ?? 0) + 1;
		const topicHandler = (data) => {
			if (data.offer && data.peer_id && data.offer_id) onMessage(rootTopic, {
				offer: data.offer.sdp,
				peerId: data.peer_id,
				hasOutgoingOffer: keys(getRoomOutstandingOffers(rootTopic)).length > 0
			}, (_, signal) => void send(client, rootTopic, {
				answer: {
					type: "answer",
					sdp: fromJson(signal).answer
				},
				offer_id: data.offer_id,
				to_peer_id: data.peer_id
			}));
			else if (data.answer && data.offer_id && data.peer_id) {
				const offer = claimOutstandingOffer(rootTopic, data.offer_id);
				if (offer) onMessage(rootTopic, {
					answer: data.answer.sdp,
					peerId: data.peer_id,
					peer: offer.peer
				}, () => {});
			}
		};
		handlers[rootTopic] = topicHandler;
		const announce = async () => {
			if (activeTokens[rootTopic] !== subscriptionToken) return;
			send(client, rootTopic, {
				numwant: offerPoolSize,
				offers: entries(await ensureOutstandingOffers(rootTopic, getOffers)).map(([id, { offer }]) => ({
					offer_id: id,
					offer: {
						type: "offer",
						sdp: offer
					}
				}))
			});
		};
		trackerAnnounceMs[client.url] = defaultAnnounceMs;
		relayFns[rootTopic] = announce;
		relayIntervals[rootTopic] = setInterval(announce, trackerAnnounceMs[client.url]);
		announce();
		return () => {
			roomSubscriberCounts[rootTopic] = Math.max(0, (roomSubscriberCounts[rootTopic] ?? 1) - 1);
			if (!roomSubscriberCounts[rootTopic]) delete roomSubscriberCounts[rootTopic];
			if (activeTokens[rootTopic] !== subscriptionToken) {
				if (!roomSubscriberCounts[rootTopic]) reclaimAllOutstandingOffers(rootTopic);
				return;
			}
			const interval = relayIntervals[rootTopic];
			if (interval) {
				clearInterval(interval);
				delete relayIntervals[rootTopic];
			}
			if (handlers[rootTopic] === topicHandler) delete handlers[rootTopic];
			if (relayFns[rootTopic] === announce) delete relayFns[rootTopic];
			delete activeTokens[rootTopic];
			if (!roomSubscriberCounts[rootTopic]) reclaimAllOutstandingOffers(rootTopic);
		};
	},
	announce: (client) => trackerAnnounceMs[client.url]
});
const joinRoom = (config, roomId, callbacks) => joinRoomStrategy({
	...config,
	trickleIce: config.trickleIce ?? false
}, roomId, callbacks);
const getRelaySockets = relayManager.getSockets;
const defaultRelayUrls = [
	"tracker.openwebtorrent.com",
	"tracker.novage.com.ua",
	"peertube.cpy.re/tracker/socket",
].map((url) => "wss://" + url);
//#endregion
export { defaultRelayUrls, getRelaySockets, joinRoom, pauseRelayReconnection, resumeRelayReconnection, selfId };

//# sourceMappingURL=index.mjs.map