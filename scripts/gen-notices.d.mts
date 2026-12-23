export interface NoticeEntry { name: string; license: string; url: string | null; texts: string[] }
export function collect(root: string): Promise<NoticeEntry[]>;
export function render(entries: NoticeEntry[]): string;
export function update(document: string, section: string): string;
