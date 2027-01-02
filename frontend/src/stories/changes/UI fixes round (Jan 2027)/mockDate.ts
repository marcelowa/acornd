/** "April 21, 2026, 14:00" in the reader's own time zone. */
export function mockDate(value: string | undefined): string {
	if (value === undefined || value === "") return "—";
	const date = new Date(value);
	if (Number.isNaN(date.getTime())) return value;
	const month = date.toLocaleString("en-US", { month: "long" });
	const time = [date.getHours(), date.getMinutes()]
		.map((part) => String(part).padStart(2, "0"))
		.join(":");
	return `${month} ${date.getDate()}, ${date.getFullYear()}, ${time}`;
}
