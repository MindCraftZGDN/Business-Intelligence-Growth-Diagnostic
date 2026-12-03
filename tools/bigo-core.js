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
    fixedCostsExMarketing:0,acquisitionCosts:0,newCustomers:0,
    investment:0,additionalFixedPerPeriod:0,additionalOrders:0,periodMonths:1
  };

  const PRIORITY_WEIGHTS={
    impact:0.30,
    evidence:0.25,
    strategicFit:0.20,
    feasibility:0.15,
    urgency:0.10
  };

  const LEGACY_DIAGNOSTIC_MAP=[0,3,4,4,5,6,7,7];

  const FINANCE_INPUT_KEYS=[
    "leads","conversionPct","averageOrderValue","variableCostPerOrder",
    "fixedCostsExMarketing","acquisitionCosts","newCustomers","investment",
    "additionalFixedPerPeriod","additionalOrders","periodMonths"
  ];

  const FINANCE_INPUT_ALIASES={
    leads:["leads"],
    conversionPct:["conversionPct","conv"],
    averageOrderValue:["averageOrderValue","aov"],
    variableCostPerOrder:["variableCostPerOrder","variable"],
    fixedCostsExMarketing:["fixedCostsExMarketing","fixed"],
    acquisitionCosts:["acquisitionCosts","marketingSpend","marketing"],
    newCustomers:["newCustomers"],
    investment:["investment"],
    additionalFixedPerPeriod:["additionalFixedPerPeriod","extraFixed"],
    additionalOrders:["additionalOrders","extraOrders"],
    periodMonths:["periodMonths","period"]
  };

  function isRecord(value){
    return !!value && typeof value==="object" && !Array.isArray(value);
  }

  function normalizeFinancePresence(finance,presence){
    const source=isRecord(finance)?finance:{};
    const flags=isRecord(presence)?presence:{};
    return Object.fromEntries(FINANCE_INPUT_KEYS.map(key=>{
      if(typeof flags[key]==="boolean") return [key,flags[key]];
      const raw=FINANCE_INPUT_ALIASES[key]
        .map(alias=>source[alias])
        .find(value=>value!==undefined);
      if(raw===undefined && key==="periodMonths") return [key,true];
      const provided=raw!==undefined && raw!==null && raw!=="" &&
        Number.isFinite(Number(raw)) && Number(raw)!==0;
      return [key,provided];
    }));
  }

  function validateImportPayload(input){
    const errors=[];
    const warnings=[];
    if(!isRecord(input)){
      return {valid:false,errors:["Корневой элемент JSON должен быть объектом."],warnings,counts:null,data:null,schemaVersion:null};
    }

    const candidate=input.data!==undefined?input.data:input;
    if(input.data!==undefined && !isRecord(input.data)) errors.push("data: ожидается объект данных.");
    const candidateVersion=isRecord(candidate)?candidate.schemaVersion:undefined;
    const declaredVersions=[input.schemaVersion,candidateVersion].filter(value=>value!==undefined);
    let schemaVersion=1;
    if(declaredVersions.length){
      const normalized=declaredVersions.map(Number);
      if(normalized.some(value=>!Number.isInteger(value) || value<1)){
        errors.push("Версия схемы должна быть положительным целым числом.");
      }else if(new Set(normalized).size>1){
        errors.push("Версии схемы в оболочке файла и данных не совпадают.");
      }else{
        schemaVersion=normalized[0];
      }
    }
    if(schemaVersion>4) errors.push("Файл создан более новой версией BI&GO Workbench. Обновите инструмент перед импортом.");
    if(!isRecord(candidate)){
      errors.push("Блок data должен быть объектом.");
      return {valid:false,errors,warnings,counts:null,schemaVersion,data:null};
    }

    const checkNumeric=(value,label)=>{
      if(value===undefined || value===null || value==="") return;
      if(typeof value==="boolean" || (typeof value!=="number" && typeof value!=="string") ||
        !Number.isFinite(Number(value))){
        errors.push(label+": ожидается конечное число, пустое значение или null.");
      }
    };
    const checkString=(value,label,allowNumber=false)=>{
      if(value===undefined || value===null) return;
      if(typeof value!=="string" && !(allowNumber && typeof value==="number")){
        errors.push(label+": ожидается текстовое значение.");
      }
    };
    const checkScore=(value,label)=>{
      if(value===undefined || value===null || value==="") return;
      if((typeof value!=="number" && typeof value!=="string") ||
        !Number.isInteger(Number(value)) || Number(value)<1 || Number(value)>5){
        errors.push(label+": допустимы только целые оценки от 1 до 5.");
      }
    };
    const checkUniqueIds=(rows,label)=>{
      const seen=new Set();
      rows.forEach((row,index)=>{
        if(row.id===undefined || row.id===null || row.id==="") return;
        const id=String(row.id);
        if(seen.has(id)) errors.push(label+"["+index+"]: повторяется идентификатор "+id+".");
        seen.add(id);
      });
    };
    const checkRows=(rows,key,required=true)=>{
      if(rows===undefined && !required) return [];
      if(!Array.isArray(rows)){
        errors.push(key+": ожидается массив.");
        return [];
      }
      rows.forEach((row,index)=>{
        if(!isRecord(row)) errors.push(key+"["+index+"]: элемент должен быть объектом.");
      });
      return rows.filter(isRecord);
    };

    const diagnostic=checkRows(candidate.diagnostic,"diagnostic");
    if(Array.isArray(candidate.diagnostic) && ![8,9].includes(candidate.diagnostic.length)){
      errors.push("diagnostic: ожидается 8 старых или 9 актуальных диагностических областей.");
    }
    diagnostic.forEach((row,index)=>{
      checkScore(row.score,"diagnostic["+index+"].score");
      if(row.applicability!==undefined && !["Применима","Не применима"].includes(row.applicability)){
        errors.push("diagnostic["+index+"].applicability: неизвестное значение.");
      }
      if(row.evidence!==undefined && !["A — подтверждено","B — хорошо подтверждено","C — гипотеза","D — неизвестно"].includes(row.evidence)){
        errors.push("diagnostic["+index+"].evidence: неизвестное значение.");
      }
      checkString(row.note,"diagnostic["+index+"].note");
      checkString(row.source,"diagnostic["+index+"].source");
    });

    if(!isRecord(candidate.finance)){
      errors.push("finance: ожидается объект.");
    }else{
      const numericKeys=[
        "leads","conversionPct","conv","averageOrderValue","aov","variableCostPerOrder","variable",
        "fixedCostsExMarketing","fixed","acquisitionCosts","marketingSpend","marketing","newCustomers",
        "investment","additionalFixedPerPeriod","extraFixed","additionalOrders","extraOrders","periodMonths","period"
      ];
      numericKeys.forEach(key=>checkNumeric(candidate.finance[key],"finance."+key));
      if(candidate.finance.currency!==undefined && candidate.finance.currency!==null && candidate.finance.currency!=="" &&
        !["USD","RUB","EUR","KZT","GBP"].includes(candidate.finance.currency)){
        errors.push("finance.currency: неподдерживаемая валюта.");
      }
    }

    const priorities=checkRows(candidate.priorities,"priorities");
    const initiatives=checkRows(candidate.initiatives,"initiatives");
    const decisions=checkRows(candidate.decisions,"decisions",false);
    checkUniqueIds(priorities,"priorities");
    checkUniqueIds(initiatives,"initiatives");
    checkUniqueIds(decisions,"decisions");

    priorities.forEach((row,index)=>{
      ["impact","evidence","strategicFit","fit","feasibility","urgency"].forEach(key=>
        checkScore(row[key],"priorities["+index+"]."+key));
      ["id","name","owner","source","risk","riskGate","decision"].forEach(key=>
        checkString(row[key],"priorities["+index+"]."+key,key==="id"));
      if(row.riskGate!==undefined && !["Не оценён","Нет критического риска","Критический риск"].includes(row.riskGate)){
        errors.push("priorities["+index+"].riskGate: неизвестное значение.");
      }
    });
    initiatives.forEach((row,index)=>{
      ["budget"].forEach(key=>checkNumeric(row[key],"initiatives["+index+"]."+key));
      ["id","name","owner","benefitOwner","goal","metric","baseline","target","actual","actualSource","actualDate","due","status","benefitStatus"].forEach(key=>
        checkString(row[key],"initiatives["+index+"]."+key,["id","baseline","target","actual"].includes(key)));
      if(row.status!==undefined && !["Запланировано","В работе","Под риском","Заблокировано","Завершено","Остановлено"].includes(row.status)){
        errors.push("initiatives["+index+"].status: неизвестное значение.");
      }
      if(row.benefitStatus!==undefined &&
        !["Planned","Baseline set","In delivery","Measuring","Realized","Sustained","At risk","Disproven","Retired"].includes(row.benefitStatus)){
        errors.push("initiatives["+index+"].benefitStatus: неизвестное значение.");
      }
    });
    decisions.forEach((row,index)=>{
      ["id","date","approver","context","options","decision","evidence","review"].forEach(key=>
        checkString(row[key],"decisions["+index+"]."+key,key==="id"));
    });

    if(candidate.financeProvided!==undefined){
      if(!isRecord(candidate.financeProvided)){
        errors.push("financeProvided: ожидается объект логических признаков заполнения.");
      }else{
        FINANCE_INPUT_KEYS.forEach(key=>{
          if(typeof candidate.financeProvided[key]!=="boolean"){
            errors.push("financeProvided."+key+": ожидается true или false.");
          }
        });
      }
    }else if(schemaVersion>=4){
      errors.push("financeProvided: отсутствуют признаки заполнения полей схемы v4.");
    }

    if(schemaVersion<4) warnings.push("Старый формат будет мигрирован в схему v4. Для старых финансовых нулей невозможно достоверно отличить пустое поле от введённого нуля; они будут отмечены как незаполненные.");
    if(candidate.decisions===undefined) warnings.push("В исходном файле отсутствует журнал решений; будет создан пустой журнал.");

    return {
      valid:errors.length===0,
      errors,
      warnings,
      counts:{
        diagnostic:diagnostic.length,
        priorities:priorities.length,
        initiatives:initiatives.length,
        decisions:decisions.length
      },
      schemaVersion,
      data:candidate
    };
  }

  function finiteNumber(value,fallback=0){
    if(value===null || value===undefined || value==="") return fallback;
    const n=Number(value);
    return Number.isFinite(n)?n:fallback;
  }

  function validScore(value){
    if(value===null || value===undefined || value==="") return false;
    const n=Number(value);
    return Number.isInteger(n) && n>=1 && n<=5;
  }

  function normalizeDiagnosticRows(input){
    const rows=Array.isArray(input)?input:[];
    if(rows.length===DIAGNOSTIC_AREAS.length){
      return DIAGNOSTIC_AREAS.map((area,i)=>{
        const d=rows[i]&&typeof rows[i]==="object"?rows[i]:{};
        return {
          score:validScore(d.score)?String(Number(d.score)):"",
          applicability:d.applicability==="Не применима"?"Не применима":"Применима",
          evidence:["A — подтверждено","B — хорошо подтверждено","C — гипотеза","D — неизвестно"].includes(d.evidence)?d.evidence:"D — неизвестно",
          note:String(d.note==null?"":d.note),
          source:String(d.source==null?"":d.source)
        };
      });
    }

    const buckets=DIAGNOSTIC_AREAS.map(()=>[]);
    if(rows.length===8){
      rows.forEach((row,oldIndex)=>{
        const target=LEGACY_DIAGNOSTIC_MAP[oldIndex];
        if(target!==undefined) buckets[target].push(row&&typeof row==="object"?row:{});
      });
    }

    return DIAGNOSTIC_AREAS.map((area,i)=>{
      const bucket=buckets[i];
      if(!bucket.length){
        return {score:"",applicability:"Применима",evidence:"D — неизвестно",note:"",source:""};
      }
      const validScores=bucket.map(x=>x.score).filter(validScore).map(Number);
      const distinctScores=[...new Set(validScores)];
      const score=distinctScores.length===1?String(distinctScores[0]):"";
      const applicability=bucket.every(x=>x.applicability==="Не применима")?"Не применима":"Применима";
      const evidenceOrder=["A — подтверждено","B — хорошо подтверждено","C — гипотеза","D — неизвестно"];
      const evidences=bucket.map(x=>x.evidence).filter(x=>evidenceOrder.includes(x));
      const evidence=evidences.sort((a,b)=>evidenceOrder.indexOf(a)-evidenceOrder.indexOf(b))[0]||"D — неизвестно";
      const notes=bucket.map(x=>String(x.note||"").trim()).filter(Boolean);
      const sources=bucket.map(x=>String(x.source||"").trim()).filter(Boolean);
      if(validScores.length>1 && distinctScores.length>1){
        notes.push("Оценка старой объединённой области не перенесена: в исходных областях были разные баллы. Требуется повторная оценка.");
      }
      if(bucket.length>1 && bucket.some(x=>x.score!==undefined && x.score!==null && x.score!=="")){
        if(validScores.length>1 && distinctScores.length===1){
          notes.push("Сохранена одинаковая оценка двух объединённых старых областей; проверьте её применимость к новой области.");
        }
      }
      return {
        score:applicability==="Не применима"?"":score,
        applicability,
        evidence,
        note:notes.join("\n"),
        source:[...new Set(sources)].join("\n")
      };
    });
  }

  function calculateFinance(raw){
    const source=raw&&typeof raw==="object"?raw:{};
    const f={...DEFAULT_FINANCE,...source};
    const warnings=[];
    const rawAcquisition=Object.prototype.hasOwnProperty.call(source,"acquisitionCosts")
      ?source.acquisitionCosts
      :(Object.prototype.hasOwnProperty.call(source,"marketingSpend")?source.marketingSpend:f.acquisitionCosts);
    const rawInputs={
      leads:f.leads,conversionPct:f.conversionPct,averageOrderValue:f.averageOrderValue,
      variableCostPerOrder:f.variableCostPerOrder,fixedCostsExMarketing:f.fixedCostsExMarketing,
      acquisitionCosts:rawAcquisition,newCustomers:f.newCustomers,investment:f.investment,
      additionalFixedPerPeriod:f.additionalFixedPerPeriod,additionalOrders:f.additionalOrders,
      periodMonths:f.periodMonths
    };

    for(const [key,value] of Object.entries(rawInputs)){
      if(value!==null && value!==undefined && value!=="" && !Number.isFinite(Number(value))){
        warnings.push("Некорректное числовое значение: "+key+". Для расчёта принято 0.");
      }else if(value!==null && value!==undefined && value!=="" && Number(value)<0){
        warnings.push("Отрицательное значение для "+key+" ограничено нулём.");
      }
    }

    const leads=Math.max(0,finiteNumber(f.leads));
    const conversionInput=finiteNumber(f.conversionPct);
    const conversionPct=Math.min(100,Math.max(0,conversionInput));
    const averageOrderValue=Math.max(0,finiteNumber(f.averageOrderValue));
    const variableCostPerOrder=Math.max(0,finiteNumber(f.variableCostPerOrder));
    const fixedCostsExMarketing=Math.max(0,finiteNumber(f.fixedCostsExMarketing));
    const acquisitionCosts=Math.max(0,finiteNumber(rawAcquisition));
    const newCustomers=Math.max(0,finiteNumber(f.newCustomers));
    const investment=Math.max(0,finiteNumber(f.investment));
    const additionalFixedPerPeriod=Math.max(0,finiteNumber(f.additionalFixedPerPeriod));
    const additionalOrders=Math.max(0,finiteNumber(f.additionalOrders));
    const periodMonths=Math.max(0,finiteNumber(f.periodMonths));

    if(conversionInput>100) warnings.push("Конверсия выше 100% ограничена 100%; проверьте числитель и знаменатель.");
    if(conversionInput<0) warnings.push("Отрицательная конверсия ограничена нулём.");
    if(variableCostPerOrder>averageOrderValue) warnings.push("Переменные затраты выше среднего чека: маржинальный вклад отрицательный.");
    if(newCustomers===0) warnings.push("CAC не рассчитывается: укажите число новых привлечённых клиентов.");
    if(periodMonths===0) warnings.push("Период расчёта должен быть больше нуля.");
    warnings.push("Постоянные расходы должны быть указаны без расходов на привлечение, поскольку затраты на привлечение учитываются отдельной строкой.");
    warnings.push("CAC использует атрибутированные затраты на привлечение и новых клиентов. Состав затрат и правило атрибуции нужно согласовать до сравнения.");
    warnings.push("Упрощённая точка безубыточности предполагает один продукт или взвешенный средний маржинальный вклад за тот же период.");

    const orders=leads*conversionPct/100;
    const revenue=orders*averageOrderValue;
    const variableCosts=orders*variableCostPerOrder;
    const contribution=revenue-variableCosts;
    const resultBeforeTaxAndUnmodelledItems=contribution-fixedCostsExMarketing-acquisitionCosts;
    const contributionPerOrder=averageOrderValue-variableCostPerOrder;
    const cac=newCustomers>0?acquisitionCosts/newCustomers:null;
    const breakEvenOrders=contributionPerOrder>0
      ?(fixedCostsExMarketing+acquisitionCosts)/contributionPerOrder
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
      contributionPerOrder,acquisitionCosts,cac,breakEvenOrders,incrementalContribution,
      incrementalNetPerPeriod,netAfterInitialInvestment,roiForSelectedPeriod,
      paybackMonths,warnings,
      assumptions:{
        fixedCostsExcludeAcquisitionCosts:true,
        cacUsesNewCustomers:true,
        cacUsesAttributedAcquisitionCosts:true,
        breakEvenSingleProductOrWeightedAverage:true,
        notFullCashFlowForecast:true
      }
    };
  }

  function scoreOpportunity(item){
    const p=item&&typeof item==="object"?item:{};
    const keys=Object.keys(PRIORITY_WEIGHTS);
    const missing=keys.filter(k=>!Number.isFinite(Number(p[k])) || p[k]==="" || Number(p[k])<1 || Number(p[k])>5);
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
    const used=rows.slice(0,DIAGNOSTIC_AREAS.length);
    const filled=used.filter(x=>x && (x.applicability==="Не применима" || validScore(x.score))).length;
    const evidenceReady=used.filter(x=>x && x.applicability!=="Не применима" && validScore(x.score) && (x.evidence==="A — подтверждено" || x.evidence==="B — хорошо подтверждено")).length;
    const notApplicable=used.filter(x=>x && x.applicability==="Не применима").length;
    return {
      total:DIAGNOSTIC_AREAS.length,
      filled,
      evidenceReady,
      notApplicable,
      unknown:DIAGNOSTIC_AREAS.length-filled
    };
  }

  return {
    DIAGNOSTIC_AREAS,
    DEFAULT_FINANCE,
    FINANCE_INPUT_KEYS,
    normalizeFinancePresence,
    validateImportPayload,
    PRIORITY_WEIGHTS,
    finiteNumber,
    validScore,
    normalizeDiagnosticRows,
    calculateFinance,
    scoreOpportunity,
    diagnosticCoverage
  };
});
