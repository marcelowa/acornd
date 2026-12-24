import { afterEach, describe, expect, it, vi } from "vitest";
import {
	assertionCredentialToJson,
	base64urlToBuffer,
	bufferToBase64url,
	creationOptionsFromJson,
	createPasskeyCredential,
	getPasskeyCredential,
	isWebAuthnAvailable,
	registrationCredentialToJson,
	requestOptionsFromJson,
} from "../webauthn";

function bytes(...values: number[]): ArrayBuffer {
	return new Uint8Array(values).buffer;
}

function b64(...values: number[]): string {
	return bufferToBase64url(bytes(...values));
}

function setPasskeyEnvironment(): {
	create: ReturnType<typeof vi.fn>;
	get: ReturnType<typeof vi.fn>;
} {
	Object.defineProperty(window, "isSecureContext", {
		configurable: true,
		value: true,
	});
	vi.stubGlobal("PublicKeyCredential", function PublicKeyCredential() {});
	const create = vi.fn();
	const get = vi.fn();
	Object.defineProperty(navigator, "credentials", {
		configurable: true,
		value: { create, get },
	});
	return { create, get };
}

afterEach(() => {
	vi.unstubAllGlobals();
	Reflect.deleteProperty(window, "isSecureContext");
	Reflect.deleteProperty(navigator, "credentials");
});

describe("WebAuthn base64url conversion", () => {
	it("round-trips bytes and handles every byte value", () => {
		expect(bufferToBase64url(bytes(1, 2, 3))).toBe("AQID");
		expect(new Uint8Array(base64urlToBuffer("AQID"))).toEqual(new Uint8Array([1, 2, 3]));
		const all = Array.from({ length: 256 }, (_, index) => index);
		const encoded = bufferToBase64url(bytes(...all));
		expect(encoded).not.toContain("=");
		expect(encoded).not.toContain("+");
		expect(encoded).not.toContain("/");
		expect(Array.from(new Uint8Array(base64urlToBuffer(encoded)))).toEqual(all);
		expect(bufferToBase64url(new Uint8Array([255, 254, 253]))).toBe("__79");
	});

	it("rejects invalid base64url with a plain sentence", () => {
		expect(() => base64urlToBuffer("not base64!")).toThrow("not valid base64url");
	});
});

describe("WebAuthn options conversion", () => {
	it("converts registration options and serializes the attestation response", async () => {
		const { create } = setPasskeyEnvironment();
		const rawId = bytes(4, 5, 6);
		create.mockResolvedValue({
			id: b64(4, 5, 6),
			rawId,
			type: "public-key",
			response: {
				clientDataJSON: bytes(1, 2, 3),
				attestationObject: bytes(7, 8, 9),
				transports: ["internal", "hybrid"],
			},
			getClientExtensionResults: () => ({ credProps: { rk: true } }),
		});
		const options = {
			rp: { name: "acornd", id: "console.example.com" },
			user: { id: "BAUG", name: "ada@example.com", displayName: "Ada" },
			challenge: "AQID",
			pubKeyCredParams: [{ type: "public-key", alg: -7 }],
			excludeCredentials: [{ type: "public-key", id: "BwgJ" }],
			authenticatorSelection: { userVerification: "required" },
			attestation: "none",
			timeout: 300000,
		};

		await expect(createPasskeyCredential(options)).resolves.toEqual({
			id: b64(4, 5, 6),
			rawId: b64(4, 5, 6),
			type: "public-key",
			response: {
				clientDataJSON: b64(1, 2, 3),
				attestationObject: b64(7, 8, 9),
				transports: ["internal", "hybrid"],
			},
			clientExtensionResults: { credProps: { rk: true } },
		});

		const call = create.mock.calls[0]?.[0] as { publicKey: PublicKeyCredentialCreationOptions };
		expect(bufferToBase64url(call.publicKey.challenge as BufferSource)).toBe("AQID");
		expect(bufferToBase64url(call.publicKey.user.id)).toBe("BAUG");
		expect(call.publicKey.user.name).toBe("ada@example.com");
		expect(call.publicKey.rp.id).toBe("console.example.com");
		expect(call.publicKey.pubKeyCredParams).toEqual([{ type: "public-key", alg: -7 }]);
		const excluded = call.publicKey.excludeCredentials?.[0];
		expect(excluded?.type).toBe("public-key");
		expect(bufferToBase64url(excluded?.id as BufferSource)).toBe("BwgJ");
		expect(call.publicKey.attestation).toBe("none");
	});

	it("converts assertion options and serializes the assertion response", async () => {
		const { get } = setPasskeyEnvironment();
		get.mockResolvedValue({
			id: b64(10, 11),
			rawId: bytes(10, 11),
			type: "public-key",
			response: {
				clientDataJSON: bytes(12),
				authenticatorData: bytes(13),
				signature: bytes(14),
				userHandle: bytes(15, 16),
			},
			getClientExtensionResults: () => ({}),
		});
		const options = {
			challenge: "CQoL",
			timeout: 300000,
			rpId: "console.example.com",
			allowCredentials: [{ type: "public-key", id: "DA0O" }],
			userVerification: "required",
		};

		await expect(getPasskeyCredential(options)).resolves.toEqual({
			id: b64(10, 11),
			rawId: b64(10, 11),
			type: "public-key",
			response: {
				clientDataJSON: b64(12),
				authenticatorData: b64(13),
				signature: b64(14),
				userHandle: b64(15, 16),
			},
			clientExtensionResults: {},
		});

		const call = get.mock.calls[0]?.[0] as { publicKey: PublicKeyCredentialRequestOptions };
		expect(bufferToBase64url(call.publicKey.challenge as BufferSource)).toBe("CQoL");
		const allowed = call.publicKey.allowCredentials?.[0];
		expect(allowed?.type).toBe("public-key");
		expect(bufferToBase64url(allowed?.id as BufferSource)).toBe("DA0O");
		expect(call.publicKey.rpId).toBe("console.example.com");
	});

	it("omits an absent user handle from an assertion response", () => {
		const serialized = assertionCredentialToJson({
			id: "AQID",
			rawId: bytes(1, 2, 3),
			type: "public-key",
			response: {
				clientDataJSON: bytes(4),
				authenticatorData: bytes(5),
				signature: bytes(6),
				userHandle: null,
			},
			clientExtensionResults: {},
		});
		expect(serialized).toEqual({
			id: "AQID",
			rawId: "AQID",
			type: "public-key",
			response: {
				clientDataJSON: b64(4),
				authenticatorData: b64(5),
				signature: b64(6),
			},
			clientExtensionResults: {},
		});
	});

	it("keeps direct serializer helpers returning the same wire shape", () => {
		const serialized = registrationCredentialToJson({
			id: "AQID",
			rawId: bytes(1, 2, 3),
			type: "public-key",
			response: {
				clientDataJSON: bytes(4),
				attestationObject: bytes(5),
			},
			getClientExtensionResults: () => ({ credProps: { rk: false } }),
		});
		expect(serialized).toEqual({
			id: "AQID",
			rawId: "AQID",
			type: "public-key",
			response: {
				clientDataJSON: b64(4),
				attestationObject: b64(5),
			},
			clientExtensionResults: { credProps: { rk: false } },
		});
	});

	it("rejects malformed options with plain sentences", () => {
		expect(() => creationOptionsFromJson(null)).toThrow("invalid passkey registration options");
		expect(() => creationOptionsFromJson({})).toThrow("missing challenge");
		expect(() => requestOptionsFromJson({})).toThrow("missing challenge");
		expect(() =>
			creationOptionsFromJson({
				challenge: "AQID",
				rp: { name: "acornd" },
				user: { id: "BAUG", name: "ada", displayName: "Ada" },
				excludeCredentials: "bad",
			}),
		).toThrow("bad exclusions");
		expect(() =>
			requestOptionsFromJson({
				challenge: "AQID",
				allowCredentials: [{ type: "bad", id: "AQID" }],
			}),
		).toThrow("invalid passkey sign-in type");
	});
});

describe("WebAuthn availability and refusal messages", () => {
	it("reports unavailable in an insecure context or without the browser API", async () => {
		const { create } = setPasskeyEnvironment();
		Object.defineProperty(window, "isSecureContext", { configurable: true, value: false });
		expect(isWebAuthnAvailable()).toBe(false);
		await expect(createPasskeyCredential({ challenge: "AQID" })).rejects.toThrow(
			"passkeys are not available here",
		);
		expect(create).not.toHaveBeenCalled();

		Object.defineProperty(window, "isSecureContext", { configurable: true, value: true });
		vi.stubGlobal("PublicKeyCredential", undefined);
		expect(isWebAuthnAvailable()).toBe(false);
	});

	it("reports available when the secure browser API is present", () => {
		setPasskeyEnvironment();
		expect(isWebAuthnAvailable()).toBe(true);
	});

	it("turns native cancellation and NotAllowedError into plain sentences", async () => {
		const { create, get } = setPasskeyEnvironment();
		const creationOptions = {
			challenge: "AQID",
			rp: { name: "acornd" },
			user: { id: "BAUG", name: "ada@example.com", displayName: "Ada" },
		};
		const requestOptions = { challenge: "AQID" };
		create.mockResolvedValueOnce(null);
		await expect(createPasskeyCredential(creationOptions)).rejects.toThrow(
			"that passkey prompt was cancelled",
		);
		create.mockRejectedValueOnce(new DOMException("denied", "NotAllowedError"));
		await expect(createPasskeyCredential(creationOptions)).rejects.toThrow(
			"that passkey prompt was cancelled or was not allowed",
		);
		get.mockRejectedValueOnce(new DOMException("aborted", "AbortError"));
		await expect(getPasskeyCredential(requestOptions)).rejects.toThrow(
			"that passkey prompt was cancelled",
		);
	});

	it("rejects an unreadable credential response", () => {
		expect(() => registrationCredentialToJson({ id: "AQID" })).toThrow("could not be read");
	});
});
