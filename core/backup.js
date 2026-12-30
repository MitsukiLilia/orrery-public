// 世界备份:把一部手机(一个聊天的小世界)导出成一个 JSON 文件,再导回来。
// 账本只存在浏览器本地(见 store.js),清浏览器数据、换浏览器、换设备都会丢——这里是唯一的出口。
// 只管文件的形状与校验,不碰库(读写在 store.js 的 dumpWorld / replaceWorld)。

export const BACKUP_FORMAT = 'orrery-world';
export const BACKUP_VERSION = 1;

/** @param {{meta:object, entries:object[]}} dump store.dumpWorld 的结果 */
export function buildBackup(dump, { pluginVersion = '', chatLength = null } = {}) {
    return {
        format: BACKUP_FORMAT,
        version: BACKUP_VERSION,
        pluginVersion,
        exportedAt: new Date().toISOString(),
        chatLength, // 导出时正文有几楼:导入到楼数对不上的聊天时拿来提醒
        owner: dump.meta?.owner || null,
        meta: dump.meta || {},
        entries: dump.entries || [],
    };
}

/**
 * 读一份备份文件的文本。格式不对就抛错(错误信息直接给用户看)。
 * 条目只留账本认的那几个字段,别的一概不带进库。
 * @returns {{meta:object, entries:object[], owner:string|null, chatLength:number|null, exportedAt:string, maxFloor:number}}
 */
export function parseBackup(text) {
    let data;
    try { data = JSON.parse(text); } catch { throw new Error('这不是一份能读的备份文件(不是 JSON)'); }
    if (!data || typeof data !== 'object' || data.format !== BACKUP_FORMAT) throw new Error('这不是 Orrery 的世界备份');
    if (!Number.isInteger(data.version) || data.version > BACKUP_VERSION) throw new Error('这份备份来自更新的版本,请先更新 Orrery');
    if (!Array.isArray(data.entries)) throw new Error('备份里没有条目列表');
    const entries = [];
    let maxFloor = -1;
    for (const e of data.entries) {
        if (!e || typeof e !== 'object' || typeof e.app !== 'string' || typeof e.type !== 'string'
            || !e.payload || typeof e.payload !== 'object' || !Number.isFinite(e.ts)) {
            throw new Error('备份里有读不懂的条目,文件可能被改过或没下载完整');
        }
        const sourceFloor = Number.isFinite(e.sourceFloor) ? e.sourceFloor : 0;
        if (sourceFloor > maxFloor) maxFloor = sourceFloor;
        entries.push({ id: String(e.id || `${e.ts.toString(36)}-imp`), ts: e.ts, sourceFloor, app: e.app, type: e.type, payload: e.payload });
    }
    const meta = (data.meta && typeof data.meta === 'object' && !Array.isArray(data.meta)) ? { ...data.meta } : {};
    delete meta.worldKey;
    return {
        meta, entries, maxFloor,
        owner: typeof meta.owner === 'string' ? meta.owner : null,
        chatLength: Number.isInteger(data.chatLength) ? data.chatLength : null,
        exportedAt: typeof data.exportedAt === 'string' ? data.exportedAt : '',
    };
}
