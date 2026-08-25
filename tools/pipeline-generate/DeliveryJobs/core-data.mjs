import {deliveryJobRegions, rawJson} from "./model.mjs";

export default [
    {
        LoopNext: rawJson([
            "DeliveryJobsAuto",
            ...deliveryJobRegions.map((region) => `DeliveryJobs${region.Id}`),
            // 仅接取阶段排在所有地区常规处理之后，避免提前占用全局唯一的接单位（#5018）
            ...deliveryJobRegions.map((region) => `DeliveryJobsAcceptOnly${region.Id}`),
            "DeliveryJobsFinished",
        ]),
        AutoNext: rawJson([
            ...deliveryJobRegions.map((region) => `DeliveryJobsAuto${region.Id}`),
            "DeliveryJobsLoop",
        ]),
    },
];
