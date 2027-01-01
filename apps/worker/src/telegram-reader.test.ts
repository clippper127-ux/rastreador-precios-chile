import { returnBigInt as bigInt } from "telegram/Helpers.js";
import { Api } from "telegram";
import { describe, expect, it } from "vitest";
import { privateOrigin } from "./telegram-reader";

const peer = (id: number) => new Api.PeerChannel({ channelId: bigInt(id) });
const message = (from: Api.TypePeer | undefined, chat: object | undefined, author: Api.TypePeer = new Api.PeerUser({ userId: bigInt(7) })) =>
  ({ fwdFrom: from && new Api.MessageFwdHeader({ date: 1, fromId: from }), forward: chat && { chat }, fromId: author }) as unknown as Api.Message;

describe("origen de un reenviado", () => {
  it("canal privado: devuelve su nombre", () => {
    expect(privateOrigin(message(peer(1), { title: "Marcas  Pro 60%" }))).toBe("Marcas Pro 60%");
  });
  it("canal público, mensaje propio, reenviado de una persona o copia automática: nada", () => {
    expect(privateOrigin(message(peer(1), { title: "Público", username: "publico" }))).toBeUndefined();
    expect(privateOrigin(message(peer(1), { title: "Público", usernames: [{}] }))).toBeUndefined();
    expect(privateOrigin(message(undefined, undefined))).toBeUndefined();
    expect(privateOrigin(message(new Api.PeerUser({ userId: bigInt(3) }), undefined))).toBeUndefined();
    expect(privateOrigin(message(peer(1), { title: "Canal del chat" }, peer(1)))).toBeUndefined();
  });
});
