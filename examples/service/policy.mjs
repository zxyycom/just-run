export const stable = rows => rows.toSorted((a, b) => b.stability - a.stability)[0].id;
export const fast = rows => rows.toSorted((a, b) => b.speed - a.speed)[0].id;
