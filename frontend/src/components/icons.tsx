import { EllipsisVertical, Paperclip, ScanSearch, Settings, X } from "lucide-react";

export function ScanSearchIcon() {
	return <ScanSearch className="mscan-icon" strokeWidth={2} aria-hidden="true" />;
}

export function KebabIcon() {
	return <EllipsisVertical className="mscan-icon" strokeWidth={2} aria-hidden="true" />;
}

export function CloseIcon() {
	return <X className="mscan-icon" strokeWidth={2} aria-hidden="true" />;
}

export function SettingsIcon() {
	return <Settings className="mscan-icon" strokeWidth={2} aria-hidden="true" />;
}

export function AttachIcon() {
	return <Paperclip className="mscan-icon" strokeWidth={2} aria-hidden="true" />;
}
