(function(root,factory){
  if(typeof module==="object" && module.exports){ module.exports=factory(); }
  else { root.BigoCore=factory(); }
})(typeof globalThis!=="undefined"?globalThis:this,function(){
  "use strict";

  const DIAGNOSTIC_AREAS=[
    ["Стратегия и бизнес-модель","Направление, ценностное предложение, источники дохода и выбор."],
    ["Рынок, клиенты и конкуренты","Сегменты, потребности, спрос, конкуренты и заменители."],
    ["Продукт и услуга","Ценность, качество, продуктовая экономика, жизненный цикл."],
    ["Финансы и экономика","P&L, баланс, денежный поток, маржа и оборотный капитал."],
    ["Маркетинг, продажи и клиентский путь","Привлечение, воронка, конверсия, удержание и монетизация."],
    ["Операции и цепочка поставок","Процессы, мощность, запасы, качество, сроки и поставщики."],
    ["Команда, управление и культура","Роли, полномочия, компетенции, мотивация и управленческий ритм."],
    ["Технологии, данные и кибербезопасность","Системы, интеграции, качество данных, доступы и устойчивость."],
    ["Риски, право и соответствие требованиям","Юридические, регуляторные, договорные и репутационные риски."]
  ];

  const DEFAULT_FINANCE={
    leads:0,conversionPct:0,averageOrderValue:0,variableCostPerOrder:0,
    fixedCostsExMarketing:0,marketingSpend:0,newCustomers:0,
    investment:0,additionalFixedPerPeriod:0,additionalOrders:0,periodMonths:1
  };

  const PRIORITY_WEIGHTS={
    impact:0.30,
    evidence:0.25,
    strategicFit:0.20,
    feasibility:0.15,
    urgency:0.10
  };

  function finiteNumber(value,fallback=0){
    if(value===null || value===undefined || value==="") return fallback;
    const n=Number(value);
    return Number.isFinite(n)?n:fallback;
  }

  function calculateFinance(raw){
    const f={...DEFAULT_FINANCE,...(raw&&typeof raw==="object"?raw:{})};
    const warnings=[];
    const leads=Math.max(0,finiteNumber(f.leads));
    const conversionPctInput=finiteNumber(f.conversionPct);
    const conversionPct=Math.min(100,Math.max(0,conversionPctInput));
    const averageOrderValue=Math.max(0,finiteNumber(f.averageOrderValue));
    const variableCostPerOrder=Math.max(0,finiteNumber(f.variableCostPerOrder));
    const fixedCostsExMarketing=Math.max(0,finiteNumber(f.fixedCostsExMarketing));
    const marketingSpend=Math.max(0,finiteNumber(f.marketingSpend));
    const newCustomers=Math.max(0,finiteNumber(f.newCustomers));
    const investment=Math.max(0,finiteNumber(f.investment));
    const additionalFixedPerPeriod=Math.max(0,finiteNumber(f.additionalFixedPerPeriod));
    const additionalOrders=Math.max(0,finiteNumber(f.additionalOrders));
    const periodMonths=Math.max(0,finiteNumber(f.periodMonths));

    if(conversionPctInput>100) warnings.push("Конверсия ограничена 100%.");
    if(variableCostPerOrder>averageOrderValue) warnings.push("Переменные затраты выше среднего чека: маржинальный вклад отрицательный.");
    if(newCustomers===0) warnings.push("CAC не рассчитывается: укажите число новых привлечённых клиентов.");
    if(periodMonths===0) warnings.push("Период расчёта должен быть больше нуля.");
    warnings.push("Постоянные расходы должны быть указаны без маркетинговых расходов, поскольку маркетинг учитывается отдельной строкой.");
    warnings.push("Упрощённая точка безубыточности предполагает один продукт/сопоставимый средний маржинальный вклад и маркетинговый бюджет как расход периода.");

    const orders=leads*conversionPct/100;
    const revenue=orders*averageOrderValue;
    const variableCosts=orders*variableCostPerOrder;
    const contribution=revenue-variableCosts;
    const resultBeforeTaxAndUnmodelledItems=contribution-fixedCostsExMarketing-marketingSpend;
    const contributionPerOrder=averageOrderValue-variableCostPerOrder;
    const cac=newCustomers>0?marketingSpend/newCustomers:null;
    const breakEvenOrders=contributionPerOrder>0
      ?(fixedCostsExMarketing+marketingSpend)/contributionPerOrder
      :null;

    const incrementalContribution=additionalOrders*contributionPerOrder;
    const incrementalNetPerPeriod=incrementalContribution-additionalFixedPerPeriod;
    const netAfterInitialInvestment=incrementalNetPerPeriod-investment;
    const roiForSelectedPeriod=investment>0?netAfterInitialInvestment/investment:null;
    const paybackMonths=(incrementalNetPerPeriod>0 && periodMonths>0)
      ?investment/(incrementalNetPerPeriod/periodMonths)
      :null;

    return {
      orders,revenue,variableCosts,contribution,resultBeforeTaxAndUnmodelledItems,
      contributionPerOrder,cac,breakEvenOrders,incrementalContribution,
      incrementalNetPerPeriod,netAfterInitialInvestment,roiForSelectedPeriod,
      paybackMonths,warnings,
      assumptions:{
        fixedCostsExcludeMarketing:true,
        cacUsesNewCustomers:true,
        breakEvenSingleProductOrWeightedAverage:true,
        notFullCashFlowForecast:true
      }
    };
  }

  function scoreOpportunity(item){
    const p=item&&typeof item==="object"?item:{};
    const keys=Object.keys(PRIORITY_WEIGHTS);
    const missing=keys.filter(k=>!Number.isFinite(Number(p[k])) || Number(p[k])<1 || Number(p[k])>5);
    const gate=p.riskGate||"Не оценён";
    if(gate==="Критический риск"){
      return {score:null,status:"Заблокировано: критический риск",weights:PRIORITY_WEIGHTS,missing};
    }
    if(gate!=="Нет критического риска"){
      return {score:null,status:"Не оценено: требуется проверка рисков",weights:PRIORITY_WEIGHTS,missing};
    }
    if(missing.length){
      return {score:null,status:"Не оценено: заполните критерии",weights:PRIORITY_WEIGHTS,missing};
    }
    const score=keys.reduce((sum,k)=>sum+Number(p[k])*PRIORITY_WEIGHTS[k],0);
    return {score:Number(score.toFixed(2)),status:"Допущено к сравнению",weights:PRIORITY_WEIGHTS,missing:[]};
  }

  function diagnosticCoverage(items){
    const rows=Array.isArray(items)?items:[];
    const filled=rows.filter(x=>x && (x.applicability==="Не применима" || (x.score!=="" && x.score!==null && x.score!==undefined))).length;
    const evidenceReady=rows.filter(x=>x && x.applicability!=="Не применима" && (x.evidence==="A — подтверждено" || x.evidence==="B — хорошо подтверждено")).length;
    const notApplicable=rows.filter(x=>x && x.applicability==="Не применима").length;
    return {
      total:DIAGNOSTIC_AREAS.length,
      filled:Math.min(filled,DIAGNOSTIC_AREAS.length),
      evidenceReady:Math.min(evidenceReady,DIAGNOSTIC_AREAS.length),
      notApplicable:Math.min(notApplicable,DIAGNOSTIC_AREAS.length)
    };
  }

  return {
    DIAGNOSTIC_AREAS,
    DEFAULT_FINANCE,
    PRIORITY_WEIGHTS,
    finiteNumber,
    calculateFinance,
    scoreOpportunity,
    diagnosticCoverage
  };
});
