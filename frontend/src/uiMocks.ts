import { createContext, useContext, type ComponentProps, type ComponentType } from "react";
import type { AccountPasskey, Person, SecretMeta } from "./bridge";

export interface MockSecretGroupProps {
	secrets: SecretMeta[];
	scope: "workspace" | "global";
	substitutes: boolean;
	busy: boolean;
	workspace: string;
	overriddenNames: Set<string>;
	onEdit: (secret: SecretMeta, scope: "workspace" | "global") => void;
	onForget: (scope: "workspace" | "global", name: string) => void;
}

export interface MockPeopleListProps {
	people: Person[];
	busy: boolean;
	onLink: (person: Person, kind: "invite" | "reset") => void;
	onEndSessions: (person: Person) => void;
	onModels: (person: Person) => void;
	onRevoke: (person: Person) => void;
	onRestore: (person: Person) => void;
	onCanCreate: (person: Person) => void;
}

export interface MockPasskeyListProps {
	passkeys: AccountPasskey[];
	busy: string | null;
	renameId: string | null;
	renameName: string;
	onRenameName: (name: string) => void;
	onStartRename: (passkey: AccountPasskey) => void;
	onSaveRename: () => void;
	onCancelRename: () => void;
	onRemove: (passkey: AccountPasskey) => void;
}

/**
 * Switches for proposed, unapproved UI changes. Only Storybook `Changes/` stories provide them;
 * the app never does, so shipped screens render as before. Each one goes away when its change is
 * made for real or dropped.
 */
export interface UiMocks {
	hideCost?: boolean;
	archive?: boolean;
	fullInspector?: boolean;
	pickerClose?: boolean;
	plainSecrets?: boolean;
	SecretGroup?: ComponentType<MockSecretGroupProps>;
	PeopleList?: ComponentType<MockPeopleListProps>;
	plainAccount?: boolean;
	PasswordInput?: ComponentType<ComponentProps<"input">>;
	plainReleases?: boolean;
	plainPeople?: boolean;
	PasskeyList?: ComponentType<MockPasskeyListProps>;
}

export const UiMocksContext = createContext<UiMocks>({});

export function useUiMocks(): UiMocks {
	return useContext(UiMocksContext);
}
