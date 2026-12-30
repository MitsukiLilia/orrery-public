// 回滚引擎:监听酒馆事件 → 世界倒带。只认 sourceFloor,不关心任何业务语义
// (联系人也是普通 RippleEntry,delete-by-floor 自动把回滚期间"新认识的人"一起抹掉)。
import { computeWorldKey, forkBranchWorld } from './world.js';

// 一层楼的指纹:发送时间 + 发言人 + 是不是用户。不看正文——编辑、翻译、正则都会改正文,而这三样
// 一层楼写下之后就不变(swipe 除外,那时会重拍快照)。
export function floorFingerprint(m) {
    return `${m?.send_date ?? ''}|${m?.name ?? ''}|${m?.is_user ? 1 : 0}`;
}

/**
 * 删前、删后两份指纹恰好差一层时,返回被删那一层在删前的下标;其余情况(没少、少了不止一层、
 * 别处也对不上)返回 null。相邻几层指纹相同时返回这一串的最后一个。
 */
export function findSingleDeleted(before, after) {
    if (!Array.isArray(before) || !Array.isArray(after) || before.length !== after.length + 1) return null;
    let i = 0;
    while (i < after.length && before[i] === after[i]) i++;
    for (let j = i; j < after.length; j++) if (before[j + 1] !== after[j]) return null;
    return i;
}

/**
 * @param {object} ctx SillyTavern.getContext() 结果
 * @param {object} store core/store.js 的导出
 * @param {(worldKey: string|null, info?: { userMessage?: boolean }) => void} onWorldChanged
 *   世界变化后的回调(刷红点/重渲染/自动刷新)。userMessage=true 表示只是用户自己发了一条消息
 */
export function registerRollback(ctx, store, onWorldChanged) {
    const { eventSource, eventTypes } = ctx;

    // 新楼层:pending 已改为完全由水位推导(见 core/generator.js),这里不再记账,
    // 只发信号让红点/网格重算——两个 app 各看各的水位,谁落后谁自己冒红点。
    function signalNewFloor() { takeSnap(); onWorldChanged(computeWorldKey(ctx)); }

    // 楼层指纹快照:每次正文有动静就重拍一份,删除事件来时用它认出被删的是哪一层(见下方 MESSAGE_DELETED)。
    // 只在内存里:刷新页面后由第一次 CHAT_CHANGED 重拍。
    let snap = { key: null, list: [] };
    function takeSnap() { snap = { key: computeWorldKey(ctx), list: (ctx.chat || []).map(floorFingerprint) }; }
    takeSnap();

    // 用户自己的消息只管亮红点:这一轮还没完,回复写完另有 MESSAGE_RECEIVED,自动刷新等那一次
    eventSource.on(eventTypes.MESSAGE_SENT, () => { takeSnap(); onWorldChanged(computeWorldKey(ctx), { userMessage: true }); });
    eventSource.on(eventTypes.MESSAGE_RECEIVED, signalNewFloor);
    eventSource.on(eventTypes.CHARACTER_MESSAGE_RENDERED, signalNewFloor);

    // 删层 → 世界倒带到 N,各 app 的水位一并夹紧。
    // ⚠️N 的语义只对「删此层及之后」精确:那条路径 `chat.length = this_del_mes` 后再 emit,
    // 新长度恰好等于起删楼层。单条删除走的是 `chat.splice(id,1)` 后 emit 新长度——**给的是删完的
    // 总长,不是被删的下标**,酒馆没有把下标告诉任何人。所以这里自己留一份楼层指纹(见 takeSnap),
    // 删除事件来时拿删前的指纹和现在的正文一比:恰好少了中间的一层,就只把它后面的楼层号前移一位
    // (store.shiftFloorsAfter,不删任何内容);认不出来(末层被删、一次删了多层、指纹对不上)
    // 一律照旧按「从 N 倒带」处理。
    eventSource.on(eventTypes.MESSAGE_DELETED, async (n) => {
        const before = snap;
        takeSnap();
        const worldKey = computeWorldKey(ctx);
        if (!worldKey || !Number.isInteger(n)) return;
        const k = before.key === worldKey ? findSingleDeleted(before.list, snap.list) : null;
        if (k !== null && k < snap.list.length) {
            await store.shiftFloorsAfter(worldKey, k);
        } else {
            await store.deleteEntriesFromFloor(worldKey, n);
            await store.clampWatermarks(worldKey, n);
        }
        onWorldChanged(worldKey);
    });

    // swipe:同样倒带到 N 并夹紧水位;水位夹紧到 N-1 后自然 < N,下次刷新会被 pending 推导重新纳入
    // (不需要再单独"重新计入待生成"——pending 本身就是水位到 tip 的推导结果)。
    eventSource.on(eventTypes.MESSAGE_SWIPED, async (n) => {
        takeSnap(); // swipe 会换掉这一层的发送时间
        const worldKey = computeWorldKey(ctx);
        if (!worldKey || !Number.isInteger(n)) return;
        await store.deleteEntriesFromFloor(worldKey, n);
        await store.clampWatermarks(worldKey, n);
        onWorldChanged(worldKey);
    });

    // 编辑楼层不触发回滚——不搞完美主义,觉得不对走手动反悔。
    eventSource.on(eventTypes.MESSAGE_EDITED, () => {});

    // 换聊天:先看这是不是刚从父聊天抄来钥匙的分支/检查点,是就先分叉世界,再对外报世界变了——
    // 顺序不能反,否则红点/自动刷新会拿着父世界的钥匙先跑一轮。
    eventSource.on(eventTypes.CHAT_CHANGED, async () => {
        await forkBranchWorld(ctx, store);
        takeSnap();
        onWorldChanged(computeWorldKey(ctx));
    });
}

/** 手动反悔:某线程 ts>=fromTs 的条目删除,contact 条目保留(线程可以是空的)。 */
export async function manualRevert(store, worldKey, threadId, fromTs) {
    await store.deleteThreadFrom(worldKey, threadId, fromTs);
}
