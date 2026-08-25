import {DELIVERY_JOB_FILL_ITEM_PRIORITY_COUNT, deliveryJobDepots, deliveryJobRegions} from "./model.mjs";

const ALL_CARGO_EXPECTED = [
    "查看报价",
    "查看報價",
    "(?i)Check\\s*Bid",
    "希望価格確認",
    "货物装箱",
    "貨物裝箱",
    "(?i)Pack\\s*Goods",
    "パッキング",
    "화물 포장",
    "입찰 보기",
];

const PACK_CARGO_EXPECTED = [
    "货物装箱",
    "貨物裝箱",
    "(?i)Pack\\s*Goods",
    "パッキング",
    "화물 포장",
];

const AUTO_DELIVERY_CONTROLLERS = [
    "Win32-Front",
    "Linux-Wlroots",
];

const AUTO_DELIVERY_RECOGNIZE_NODES = [
    "AutoDeliveryRecognizeDepot",
    "AutoDeliveryRecognizeDestination",
];

function buildCargoAnchor(
    depot,
    bidAction,
    ongoingDeliveryAction = "DeliveryJobsStopForOngoingDelivery",
    goToDepot = depot.DepotScene,
    afterAcceptJob = "DeliveryJobsDeliverQuickly",
) {
    return {
        DeliveryJobsSelectPriorityItems: `DeliveryJobsSelectPriorityItems${depot.RegionId}`,
        DeliveryJobsRedistributionBidAction: bidAction,
        DeliveryJobsOngoingDeliveryAction: ongoingDeliveryAction,
        DeliveryJobsAfterAcceptJob: afterAcceptJob,
        DeliveryJobsGoToDepot: goToDepot,
    };
}

function buildModeOverride(depot, {deliveryEnabled, cargoEnabled, cargoExpected, bidAction, ongoingDeliveryAction}) {
    const deliveryNode = `DeliveryJobsEnter${depot.Id}DeliveryJob`;
    const cargoNode = `DeliveryJobsEnter${depot.Id}Cargo`;
    const cargoCheckNode = `DeliveryJobsCheck${depot.Id}Cargo`;
    const pipelineOverride = {
        [deliveryNode]: {
            enabled: deliveryEnabled,
        },
        [cargoNode]: {
            enabled: cargoEnabled,
        },
    };

    if (cargoEnabled) {
        pipelineOverride[cargoNode].anchor = buildCargoAnchor(depot, bidAction, ongoingDeliveryAction);
        pipelineOverride[cargoCheckNode] = {
            expected: cargoExpected,
        };
    }

    return pipelineOverride;
}

// 仅接取会占用全局唯一的接单位，导致后续需要接单的仓储节点全部无法处理（#5018）。
// 仅接取类配置改为启用仓储节点的“仅接取阶段”入口，在所有地区常规处理完成后统一执行；
// 阶段内接单位被占时跳过而不是停止任务。
// ponytail: 仅接取阶段内按仓储节点字典序执行；多个仅接取节点争抢同一接单位时只有第一个能接到，
// 如需按报价优先等更精细的阶段内排序再拆分入口。
function buildAcceptOnlyPhaseOverride(depot, bidAction) {
    return {
        [`DeliveryJobsEnter${depot.Id}CargoAcceptOnly`]: {
            enabled: true,
            anchor: buildCargoAnchor(depot, bidAction, "DeliveryJobsSkipOngoingDelivery"),
        },
        [`DeliveryJobsAcceptOnly${depot.RegionId}`]: {
            enabled: true,
        },
    };
}

function buildDepotOption(depot) {
    return {
        type: "select",
        label: `$global.region.${depot.Id}`,
        cases: [
            {
                name: "Transfer",
                label: "$task.DeliveryJobs.DepotAction.Transfer",
                pipeline_override: buildModeOverride(depot, {
                    deliveryEnabled: true,
                    cargoEnabled: true,
                    cargoExpected: ALL_CARGO_EXPECTED,
                    bidAction: "DeliveryJobsRedistributionBidNextStep",
                }),
            },
            ...(depot.AutoDeliverySupported
                ? [
                      {
                          name: "AutoDelivery",
                          label: "$task.DeliveryJobs.DepotAction.AutoDelivery",
                          pipeline_override: buildAutoDeliveryOverride(depot, {
                              bidAction: "DeliveryJobsRedistributionBidNextStep",
                          }),
                      },
                  ]
                : []),
            {
                name: "ByQuote",
                label: "$task.DeliveryJobs.DepotAction.ByQuote",
                option: [
                    `DeliveryJobsQuoteThreshold${depot.Id}`,
                    `DeliveryJobsAtLeastMinimumQuoteAction${depot.Id}`,
                    `DeliveryJobsBelowMinimumQuoteAction${depot.Id}`,
                ],
                pipeline_override: buildModeOverride(depot, {
                    deliveryEnabled: false,
                    cargoEnabled: true,
                    cargoExpected: ALL_CARGO_EXPECTED,
                    bidAction: `DeliveryJobsDecide${depot.Id}Quote`,
                }),
            },
            {
                name: "AcceptJobOnly",
                label: "$task.DeliveryJobs.DepotAction.AcceptJobOnly",
                pipeline_override: {
                    ...buildModeOverride(depot, {
                        deliveryEnabled: false,
                        cargoEnabled: false,
                    }),
                    [`DeliveryJobsCheck${depot.Id}Cargo`]: {
                        expected: ALL_CARGO_EXPECTED,
                    },
                    ...buildAcceptOnlyPhaseOverride(depot, "DeliveryJobsRedistributionBidNextStep"),
                },
            },
            {
                name: "PackCargoOnly",
                label: "$task.DeliveryJobs.DepotAction.PackCargoOnly",
                pipeline_override: buildModeOverride(depot, {
                    deliveryEnabled: false,
                    cargoEnabled: true,
                    cargoExpected: PACK_CARGO_EXPECTED,
                    bidAction: "DeliveryJobsBackToDepotFromBid",
                    ongoingDeliveryAction: "DeliveryJobsSkipOngoingDelivery",
                }),
            },
            {
                name: "Disabled",
                label: "$task.DeliveryJobs.DepotAction.Disabled",
                pipeline_override: buildModeOverride(depot, {
                    deliveryEnabled: false,
                    cargoEnabled: false,
                }),
            },
        ],
        default_case: "Transfer",
    };
}

function buildQuoteThresholdOption(depot) {
    const inputName = `DeliveryJobsQuoteThreshold${depot.Id}Value`;
    const comparisonExpressions = [
        [
            `DeliveryJobs${depot.Id}QuoteAtLeastMinimum`,
            `{DeliveryJobsSelectedBidPrice}>={${inputName}}`,
        ],
        [
            `DeliveryJobs${depot.Id}QuoteBelowMinimum`,
            `{DeliveryJobsSelectedBidPrice}<{${inputName}}`,
        ],
    ];

    return {
        type: "input",
        label: "$task.DeliveryJobs.QuoteThreshold.label",
        description: "$task.DeliveryJobs.QuoteThreshold.description",
        inputs: [
            {
                name: inputName,
                label: "$task.DeliveryJobs.QuoteThreshold.inputs.Value.label",
                description: "$task.DeliveryJobs.QuoteThreshold.inputs.Value.description",
                // The input is interpolated into an expression string; using "int" would parse the whole expression as an integer.
                pipeline_type: "string",
                verify: "^\\d+$",
                default: "119000",
                pattern_msg: "$task.DeliveryJobs.QuoteThreshold.inputs.Value.pattern_msg",
            },
        ],
        pipeline_override: Object.fromEntries(
            comparisonExpressions.map(
                ([
                    node,
                    expression,
                ]) => [
                    node,
                    {
                        custom_recognition_param: {
                            expression,
                        },
                    },
                ],
            ),
        ),
    };
}

function buildQuoteActionOption(depot, {comparison, label, description, defaultCase}) {
    const comparisonNode = `DeliveryJobs${depot.Id}Quote${comparison}`;
    return {
        type: "select",
        label,
        description,
        cases: [
            {
                name: "Transfer",
                label: "$task.DeliveryJobs.QuoteAction.Transfer",
                pipeline_override: {
                    [comparisonNode]: {
                        anchor: {
                            DeliveryJobsQuoteAction: "DeliveryJobsQuoteTransferJob",
                            DeliveryJobsGoToDepot: `DeliveryJobsReturnAndTransfer${depot.Id}`,
                        },
                    },
                },
            },
            ...(depot.AutoDeliverySupported
                ? [
                      {
                          name: "AutoDelivery",
                          label: "$task.DeliveryJobs.QuoteAction.AutoDelivery",
                          pipeline_override: {
                              [comparisonNode]: {
                                  anchor: {
                                      DeliveryJobsQuoteAction: "DeliveryJobsQuoteAcceptJobOnly",
                                      DeliveryJobsGoToDepot: `DeliveryJobsOpenOngoingAutoDelivery${depot.Id}`,
                                  },
                              },
                          },
                      },
                  ]
                : []),
            {
                name: "AcceptJobOnly",
                label: "$task.DeliveryJobs.QuoteAction.AcceptJobOnly",
                // 任一分支选择仅接取时，本仓储节点可能以持有接单位收尾，
                // 因此整个节点换到仅接取阶段执行（覆盖父级 ByQuote 启用的常规入口）
                pipeline_override: {
                    [comparisonNode]: {
                        anchor: {
                            DeliveryJobsQuoteAction: "DeliveryJobsQuoteAcceptJobOnly",
                            DeliveryJobsGoToDepot: depot.DepotScene,
                        },
                    },
                    [`DeliveryJobsEnter${depot.Id}Cargo`]: {
                        enabled: false,
                    },
                    ...buildAcceptOnlyPhaseOverride(depot, `DeliveryJobsDecide${depot.Id}Quote`),
                    // 另一分支若是全自动送货，送货完成后回到仅接取阶段循环而不是常规区域循环
                    ...(depot.AutoDeliverySupported
                        ? {
                              [`DeliveryJobsAutoDelivery${depot.Id}`]: {
                                  anchor: {
                                      AutoDeliveryAfterSubmitGoods: `DeliveryJobsAcceptOnly${depot.RegionId}Loop`,
                                  },
                              },
                          }
                        : {}),
                },
            },
            {
                name: "DoNotAccept",
                label: "$task.DeliveryJobs.QuoteAction.DoNotAccept",
                pipeline_override: {
                    [comparisonNode]: {
                        anchor: {
                            DeliveryJobsQuoteAction: "DeliveryJobsQuoteDoNotAccept",
                            DeliveryJobsGoToDepot: depot.DepotScene,
                        },
                    },
                },
            },
        ],
        default_case: defaultCase,
    };
}

function buildAutoDeliveryOverride(depot, {bidAction}) {
    const deliveryNode = `DeliveryJobsEnter${depot.Id}DeliveryJob`;
    const cargoNode = `DeliveryJobsEnter${depot.Id}Cargo`;
    const openOngoingAutoDelivery = `DeliveryJobsOpenOngoingAutoDelivery${depot.Id}`;
    const autoDelivery = `DeliveryJobsAutoDelivery${depot.Id}`;
    return {
        [deliveryNode]: {
            enabled: true,
            next: [autoDelivery],
        },
        [cargoNode]: {
            enabled: true,
            anchor: buildCargoAnchor(depot, bidAction, openOngoingAutoDelivery, openOngoingAutoDelivery),
        },
    };
}

function buildAutoDeliveryRiskAcknowledgementOption() {
    return {
        type: "switch",
        controller: AUTO_DELIVERY_CONTROLLERS,
        label: "$task.AutoDeliveryRiskAcknowledgement.label",
        description: "$task.AutoDeliveryRiskAcknowledgement.description",
        default_case: "No",
        cases: [
            {
                name: "No",
                pipeline_override: {
                    DeliveryJobsAutoDeliveryGuard: {
                        enabled: true,
                    },
                },
            },
            {
                name: "Yes",
                pipeline_override: {
                    DeliveryJobsAutoDeliveryGuard: {
                        enabled: false,
                    },
                },
            },
        ],
    };
}

function buildAutoDeliveryPreferZiplineOption() {
    const buildCase = (name, zip) => ({
        name,
        pipeline_override: Object.fromEntries(
            AUTO_DELIVERY_RECOGNIZE_NODES.map((node) => [
                node,
                {
                    custom_action_param: {
                        zip,
                    },
                },
            ]),
        ),
    });

    return {
        type: "switch",
        controller: AUTO_DELIVERY_CONTROLLERS,
        label: "$task.AutoDeliveryPreferZipline.label",
        description: "$task.AutoDeliveryPreferZipline.description",
        default_case: "No",
        cases: [
            buildCase("No", false),
            buildCase("Yes", true),
        ],
    };
}

function buildRegionOption(region) {
    return {
        type: "switch",
        label: `$global.region.${region.Id}`,
        default_case: "Yes",
        cases: [
            {
                name: "Yes",
                pipeline_override: {
                    [`DeliveryJobs${region.Id}`]: {
                        enabled: true,
                    },
                },
                option: region.Depots,
            },
            {
                name: "No",
                pipeline_override: {
                    [`DeliveryJobs${region.Id}`]: {
                        enabled: false,
                    },
                },
            },
        ],
    };
}

function priorityOptionName(regionId, priority) {
    return `WhatToFill${regionId}Priority${priority}`;
}

function priorityOptionNames(regionId) {
    return Array.from({length: DELIVERY_JOB_FILL_ITEM_PRIORITY_COUNT}, (_, index) =>
        priorityOptionName(regionId, index + 1),
    );
}

function buildFillItemPriorityRegionOption(region) {
    return {
        type: "switch",
        label: `$global.region.${region.Id}`,
        description: "$task.DeliveryJobs.FillItemPriorityRegionDescription",
        cases: [
            {
                name: "Yes",
                option: priorityOptionNames(region.Id),
                pipeline_override: {
                    [`DeliveryJobsSelectPriorityItems${region.Id}`]: {
                        next: [
                            `DeliveryJobsStartFill${region.Id}Priority1`,
                        ],
                    },
                },
            },
            {
                name: "No",
            },
        ],
        default_case: "Yes",
    };
}

function buildFillItemCases(region, priority) {
    const cases = region.FillItems.map((item) => ({
        name: item.Id,
        label: item.Label,
        pipeline_override: {
            [`DeliveryJobsStartFill${region.Id}Priority${priority}`]: {
                enabled: true,
            },
            [`DeliveryJobsSelectItemToFill${region.Id}Priority${priority}`]: {
                enabled: true,
                custom_recognition_param: {
                    grid_type: "shipment",
                    item_ids: [
                        item.ItemId,
                    ],
                    item_recheck_filters: [
                        item.RecheckFilter,
                    ],
                    deduplicate: true,
                },
            },
        },
    }));
    if (priority > 1) {
        cases.unshift({
            name: "None",
            label: "$task.DeliveryJobs.FillItemPriorityNone",
        });
    }
    return cases;
}

function buildTaskOptions() {
    const options = {};
    for (const region of deliveryJobRegions) {
        options[region.Id] = buildRegionOption(region);
        for (const depotId of region.Depots) {
            const depot = deliveryJobDepots.find((item) => item.Id === depotId);
            options[depot.Id] = buildDepotOption(depot);
            options[`DeliveryJobsQuoteThreshold${depot.Id}`] = buildQuoteThresholdOption(depot);
            options[`DeliveryJobsAtLeastMinimumQuoteAction${depot.Id}`] = buildQuoteActionOption(depot, {
                comparison: "AtLeastMinimum",
                label: "$task.DeliveryJobs.AtLeastMinimumQuoteAction.label",
                description: "$task.DeliveryJobs.AtLeastMinimumQuoteAction.description",
                defaultCase: "Transfer",
            });
            options[`DeliveryJobsBelowMinimumQuoteAction${depot.Id}`] = buildQuoteActionOption(depot, {
                comparison: "BelowMinimum",
                label: "$task.DeliveryJobs.BelowMinimumQuoteAction.label",
                description: "$task.DeliveryJobs.BelowMinimumQuoteAction.description",
                defaultCase: "AcceptJobOnly",
            });
        }
    }

    options.DeliveryJobsAutoDeliveryRiskAcknowledgement = buildAutoDeliveryRiskAcknowledgementOption();
    options.DeliveryJobsAutoDeliveryPreferZipline = buildAutoDeliveryPreferZiplineOption();
    options.PackCargoSelectItem = {
        type: "switch",
        label: "$task.DeliveryJobs.PackCargoSelectItem.label",
        description: "$task.DeliveryJobs.PackCargoSelectItem.description",
        cases: [
            {
                name: "Yes",
                pipeline_override: {
                    DeliveryJobsSelectTypeOfGoodsToPackNextStep: {
                        next: [
                            "[Anchor]DeliveryJobsSelectPriorityItems",
                        ],
                    },
                },
                option: deliveryJobRegions.map((region) => `FillItemPriorities${region.Id}`),
            },
            {
                name: "No",
            },
        ],
        default_case: "No",
    };

    for (const region of deliveryJobRegions) {
        options[`FillItemPriorities${region.Id}`] = buildFillItemPriorityRegionOption(region);
        for (let priority = 1; priority <= DELIVERY_JOB_FILL_ITEM_PRIORITY_COUNT; priority += 1) {
            options[priorityOptionName(region.Id, priority)] = {
                type: "select",
                label: `$task.DeliveryJobs.WhatToFill${region.Id}Priority${priority}`,
                cases: buildFillItemCases(region, priority),
                default_case: priority === 1 ? region.DefaultFillItem : "None",
            };
        }
    }
    return options;
}

export default function buildDeliveryJobsTask() {
    return {
        task: [
            {
                name: "DeliveryJobs",
                label: "$task.DeliveryJobs.label",
                entry: "DeliveryJobsMain",
                description: "$task.DeliveryJobs.description",
                option: [
                    ...deliveryJobRegions.map((region) => region.Id),
                    "PackCargoSelectItem",
                    "DeliveryJobsAutoDeliveryRiskAcknowledgement",
                    "DeliveryJobsAutoDeliveryPreferZipline",
                ],
                controller: [
                    "ADB",
                    "CloudADB",
                    "Linux-Gamescope",
                    "Linux-ScreenCast",
                    "Linux-Wlroots",
                    "MacOS-Background",
                    "MacOS-Front",
                    "PlayCover",
                    "Win32-Front"
                ],
                group: [
                    "regional_development",
                ],
            },
        ],
        option: buildTaskOptions(),
    };
}
