/**
 * Browser WebAuthn glue for the passkey routes. The gateway sends options as the Go
 * WebAuthn library's JSON (base64url strings), and accepts the browser credential in the
 * same JSON shape (base64url strings). This module is the only place that converts between
 * those strings and the ArrayBuffers `navigator.credentials` expects.
 */

type JsonRecord = Record<string, unknown>;

function isRecord(value: unknown): value is JsonRecord {
	return typeof value === "object" && value !== null && !Array.isArray(value);
}

function recordOf(value: unknown, what: string): JsonRecord {
	if (!isRecord(value)) throw new Error(`the gateway sent invalid ${what} options`);
	return value;
}

function requiredString(record: JsonRecord, key: string, what: string): string {
	const value = record[key];
	if (typeof value !== "string" || value === "") {
		throw new Error(`the gateway sent invalid ${what} options: missing ${key}`);
	}
	return value;
}

function decodeBase64url(value: string): ArrayBuffer {
	const normalized = value.replace(/-/g, "+").replace(/_/g, "/");
	const padded = normalized + "=".repeat((4 - (normalized.length % 4)) % 4);
	let binary: string;
	try {
		binary = atob(padded);
	} catch {
		throw new Error("the passkey data is not valid base64url");
	}
	const bytes = new Uint8Array(binary.length);
	for (let index = 0; index < binary.length; index += 1) {
		bytes[index] = binary.charCodeAt(index);
	}
	return bytes.buffer;
}

function encodeBase64url(value: ArrayBuffer | ArrayBufferView): string {
	const bytes =
		value instanceof ArrayBuffer
			? new Uint8Array(value)
			: new Uint8Array(value.buffer, value.byteOffset, value.byteLength);
	let binary = "";
	for (const byte of bytes) binary += String.fromCharCode(byte);
	return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

export function base64urlToBuffer(value: string): ArrayBuffer {
	return decodeBase64url(value);
}

export function bufferToBase64url(value: ArrayBuffer | ArrayBufferView): string {
	return encodeBase64url(value);
}

/** Whether this browser can run a WebAuthn ceremony on this address. */
export function isWebAuthnAvailable(): boolean {
	if (typeof window === "undefined" || window.isSecureContext !== true) return false;
	if (typeof navigator === "undefined") return false;
	if (typeof globalThis.PublicKeyCredential !== "function") return false;
	const credentials = navigator.credentials;
	return (
		credentials !== undefined &&
		typeof credentials.create === "function" &&
		typeof credentials.get === "function"
	);
}

function requireWebAuthn(): void {
	if (!isWebAuthnAvailable()) {
		throw new Error(
			"passkeys are not available here: use HTTPS or localhost, or use a password",
		);
	}
}

function convertDescriptor(raw: unknown, what: string): PublicKeyCredentialDescriptor {
	const record = recordOf(raw, what);
	const id = requiredString(record, "id", what);
	const type = requiredString(record, "type", what);
	if (type !== "public-key") throw new Error(`the gateway sent an invalid ${what} type`);
	const converted: JsonRecord = { ...record, id: decodeBase64url(id), type };
	return converted as unknown as PublicKeyCredentialDescriptor;
}

/** Turn the gateway's registration options JSON into browser creation options. */
export function creationOptionsFromJson(raw: unknown): PublicKeyCredentialCreationOptions {
	const record = recordOf(raw, "passkey registration");
	const challenge = requiredString(record, "challenge", "passkey registration");
	const userRecord = recordOf(record.user, "passkey registration");
	const user: JsonRecord = {
		...userRecord,
		id: decodeBase64url(requiredString(userRecord, "id", "passkey registration user")),
		name: requiredString(userRecord, "name", "passkey registration user"),
		displayName: requiredString(userRecord, "displayName", "passkey registration user"),
	};
	const rpRecord = recordOf(record.rp, "passkey registration");
	const rp: JsonRecord = {
		...rpRecord,
		name: requiredString(rpRecord, "name", "passkey registration relying party"),
	};
	const converted: JsonRecord = {
		...record,
		challenge: decodeBase64url(challenge),
		user,
		rp,
	};
	if (record.excludeCredentials !== undefined) {
		if (!Array.isArray(record.excludeCredentials)) {
			throw new Error(
				"the gateway sent invalid passkey registration options: bad exclusions",
			);
		}
		converted.excludeCredentials = record.excludeCredentials.map((item) =>
			convertDescriptor(item, "passkey registration"),
		);
	}
	return converted as unknown as PublicKeyCredentialCreationOptions;
}

/** Turn the gateway's assertion options JSON into browser request options. */
export function requestOptionsFromJson(raw: unknown): PublicKeyCredentialRequestOptions {
	const record = recordOf(raw, "passkey sign-in");
	const challenge = requiredString(record, "challenge", "passkey sign-in");
	const converted: JsonRecord = { ...record, challenge: decodeBase64url(challenge) };
	if (record.allowCredentials !== undefined) {
		if (!Array.isArray(record.allowCredentials)) {
			throw new Error("the gateway sent invalid passkey sign-in options: bad credentials");
		}
		converted.allowCredentials = record.allowCredentials.map((item) =>
			convertDescriptor(item, "passkey sign-in"),
		);
	}
	return converted as unknown as PublicKeyCredentialRequestOptions;
}

function base64urlField(response: JsonRecord, key: string): string {
	const value = response[key];
	if (value instanceof ArrayBuffer || ArrayBuffer.isView(value)) {
		return encodeBase64url(value);
	}
	throw new Error(`the passkey response is missing ${key}`);
}

function optionalBase64urlField(response: JsonRecord, key: string): string | undefined {
	const value = response[key];
	if (value === undefined || value === null) return undefined;
	if (value instanceof ArrayBuffer || ArrayBuffer.isView(value)) {
		if (value.byteLength === 0) return undefined;
		return encodeBase64url(value);
	}
	throw new Error(`the passkey response has an invalid ${key}`);
}

function extensionResultsOf(record: JsonRecord): JsonRecord {
	const method = record.getClientExtensionResults;
	if (typeof method === "function") {
		const results: unknown = Reflect.apply(method, record, []);
		if (isRecord(results)) return results;
		return {};
	}
	if (isRecord(record.clientExtensionResults)) return record.clientExtensionResults;
	return {};
}

function credentialParts(credential: unknown): {
	record: JsonRecord;
	id: string;
	rawId: string;
	type: string;
	response: JsonRecord;
} {
	if (!isRecord(credential)) throw new Error("the passkey response could not be read");
	const record = credential;
	const rawIdValue = record.rawId;
	if (!(rawIdValue instanceof ArrayBuffer) && !ArrayBuffer.isView(rawIdValue)) {
		throw new Error("the passkey response could not be read: missing rawId");
	}
	const rawId = encodeBase64url(rawIdValue);
	const idValue = record.id;
	const id = typeof idValue === "string" && idValue !== "" ? idValue : rawId;
	const typeValue = record.type;
	if (typeValue !== "public-key") {
		throw new Error("the passkey response could not be read: not a public key");
	}
	if (!isRecord(record.response)) {
		throw new Error("the passkey response could not be read: missing response");
	}
	return { record, id, rawId, type: typeValue, response: record.response };
}

/** Serialize a registration credential into the JSON the Go WebAuthn library accepts. */
export function registrationCredentialToJson(credential: unknown): JsonRecord {
	const parts = credentialParts(credential);
	const response: JsonRecord = {
		clientDataJSON: base64urlField(parts.response, "clientDataJSON"),
		attestationObject: base64urlField(parts.response, "attestationObject"),
	};
	if (Array.isArray(parts.response.transports)) {
		const transports = parts.response.transports.filter(
			(item): item is string => typeof item === "string",
		);
		if (transports.length > 0) response.transports = transports;
	}
	return {
		id: parts.id,
		rawId: parts.rawId,
		type: parts.type,
		response,
		clientExtensionResults: extensionResultsOf(parts.record),
	};
}

/** Serialize an assertion credential into the JSON the Go WebAuthn library accepts. */
export function assertionCredentialToJson(credential: unknown): JsonRecord {
	const parts = credentialParts(credential);
	const response: JsonRecord = {
		clientDataJSON: base64urlField(parts.response, "clientDataJSON"),
		authenticatorData: base64urlField(parts.response, "authenticatorData"),
		signature: base64urlField(parts.response, "signature"),
	};
	const userHandle = optionalBase64urlField(parts.response, "userHandle");
	if (userHandle !== undefined) response.userHandle = userHandle;
	return {
		id: parts.id,
		rawId: parts.rawId,
		type: parts.type,
		response,
		clientExtensionResults: extensionResultsOf(parts.record),
	};
}

function passkeyErrorSentence(error: unknown): string {
	const name = isRecord(error) && typeof error.name === "string" ? error.name : "";
	const message =
		isRecord(error) && typeof error.message === "string"
			? error.message
			: error instanceof Error
				? error.message
				: "";
	if (name === "NotAllowedError") {
		return "that passkey prompt was cancelled or was not allowed";
	}
	if (name === "AbortError") return "that passkey prompt was cancelled";
	if (name === "InvalidStateError") {
		return "this device already has a passkey for that account";
	}
	if (name === "NotSupportedError" || name === "SecurityError") {
		return "passkeys are not available here: use HTTPS or localhost, or use a password";
	}
	if (message !== "") return message;
	return "that passkey could not be used: try again";
}

async function runPasskeyCeremony(
	call: () => Promise<Credential | null>,
	serialize: (credential: unknown) => JsonRecord,
): Promise<JsonRecord> {
	requireWebAuthn();
	let credential: Credential | null;
	try {
		credential = await call();
	} catch (error) {
		throw new Error(passkeyErrorSentence(error));
	}
	if (credential === null) throw new Error("that passkey prompt was cancelled");
	try {
		return serialize(credential);
	} catch (error) {
		throw new Error(passkeyErrorSentence(error));
	}
}

export async function createPasskeyCredential(optionsJson: unknown): Promise<JsonRecord> {
	return await runPasskeyCeremony(
		() =>
			navigator.credentials.create({
				publicKey: creationOptionsFromJson(optionsJson),
			}),
		registrationCredentialToJson,
	);
}

export async function getPasskeyCredential(optionsJson: unknown): Promise<JsonRecord> {
	return await runPasskeyCeremony(
		() =>
			navigator.credentials.get({
				publicKey: requestOptionsFromJson(optionsJson),
			}),
		assertionCredentialToJson,
	);
}
