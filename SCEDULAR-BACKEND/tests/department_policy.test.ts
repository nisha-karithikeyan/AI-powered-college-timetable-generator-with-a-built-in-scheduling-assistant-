import {describe,it,expect} from 'vitest'
import {teacherWeekConflicts} from '../src/solver/teacherWeek.js'
import {runOrToolsSolver} from '../src/solver/pySolverBridge.js'
import {defaultScheduleConfig} from '../src/utils/grid.js'
import type {Assignment,Faculty} from '../src/types.js'
const faculty=[{id:'F',name:'Teacher',designation:null,maxDailyPeriods:5,maxWeeklyPeriods:25}] as Faculty[]
const row=(start:number,end:number):Assignment=>({sectionId:'A',courseId:'S',subjectId:'S',facultyId:'F',day:'MON',startPeriod:start,endPeriod:end,blockType:'THEORY'})
describe('department pins and teacher welfare',()=>{
 it('credits an additional P4/P5 day only for the approved section, day and teacher',()=>{
  const pinned=[{...row(4,5),day:'WED'},{...row(4,5),day:'FRI'}]
  const rules=[{sectionId:'A',semester:'VIII',day:'MON',facultyIds:['F']}]
  const check=(extra:Assignment)=>teacherWeekConflicts([...pinned,extra],faculty,pinned,[],new Map(),{}, {},[],rules)
  expect(check(row(4,5))).toEqual([])
  expect(check({...row(4,5),sectionId:'B'}).some(c=>c.message.includes('Only one'))).toBe(true)
  expect(check({...row(4,5),day:'TUE'}).some(c=>c.message.includes('Only one'))).toBe(true)
  expect(check(row(3,5)).some(c=>c.message.includes('Both P3 and P6'))).toBe(true)
 })
 it('allows varied fourth-year morning blocks and prefers alternating subjects',async()=>{
  for(const year of ['Year 4','Year 3']) {
   const r=await runOrToolsSolver({faculty,sections:[{id:'A',name:'A',year,semester:year==='Year 4'?'VIII':'VI',studentCount:30}],
    units:['S','S','PROJECT'].map((courseId,i)=>({unitId:String(i),sectionId:'A',courseId,facultyIds:['F'],blockType:'THEORY' as const,length:1,allowedSlots:['MON:1','MON:2','MON:3']})),
    config:{...defaultScheduleConfig(),maxConsecutiveTheoryPeriods:2},labs:[],unavailability:[],fixedAssignments:[],pinnedSlots:[],options:{deadlineMs:2000}})
   expect(r.status).toBe(year==='Year 4'?'GREEN':'RED')
   if(year==='Year 4') expect(r.assignments.find(a=>a.courseId==='PROJECT')?.startPeriod).toBe(2)
  }
 },30000)
 it('limits approved rest exceptions to the configured teacher day section and period',()=>{
  const rule={facultyId:'F',sectionId:'A',semester:'VIII',day:'MON',rule:'P4_P5_REST' as const,periods:[3]}
  const check=(rows:Assignment[],overrides=[rule])=>teacherWeekConflicts(rows,faculty,[],[],new Map(),{}, {},overrides)
  expect(check([row(3,5)])).toEqual([])
  expect(check([row(4,6)])).toHaveLength(1)
  expect(check([{...row(3,5),day:'TUE'}])).toHaveLength(1)
  expect(check([{...row(3,5),sectionId:'B'}])).toHaveLength(1)
  expect(check([row(3,5)],[{...rule,facultyId:'G'}])).toHaveLength(1)
 })
 it('scopes a continuous-period approval to its semester',async()=>{
  for(const semester of ['VIII','VI']) {
   const r=await runOrToolsSolver({faculty,sections:[{id:'A',name:'A',year:'Year 4',semester:'VIII',studentCount:30}],
    units:[6,7,8].map(p=>({unitId:String(p),sectionId:'A',courseId:'S'+p,facultyIds:['F'],blockType:'THEORY' as const,length:1,allowedSlots:['MON:'+p]})),
    config:{...defaultScheduleConfig(),maxConsecutiveTheoryPeriods:2,teacherPeriodExceptions:[{facultyId:'F',sectionId:'A',semester,day:'MON',rule:'CONTINUOUS',periods:[6,7,8]}]},labs:[],unavailability:[],fixedAssignments:[],pinnedSlots:[],options:{deadlineMs:2000}})
   expect(r.status).toBe(semester==='VIII'?'GREEN':'RED')
  }
 },30000)
 it('does not transfer a reviewed subject repeat budget to another subject',async()=>{
  for(const subject of ['S','OTHER']) {
   const r=await runOrToolsSolver({faculty,sections:[{id:'A',name:'A',year:'Year 2',semester:'IV',studentCount:30}],
    units:Array.from({length:5},(_,i)=>({unitId:String(i),sectionId:'A',courseId:'S',facultyIds:['F'],blockType:'THEORY' as const,length:1,isCore:true,allowedSlots:['MON:1','MON:3','WED:1','THU:2','FRI:3']})),
    config:{...defaultScheduleConfig(),coreSpreadPlans:[{sectionId:'A',semester:'IV',weeklyRepeatsBySubject:{[subject]:1}}]},labs:[],unavailability:[],fixedAssignments:[],pinnedSlots:[],forcedCoreRepeats:{A:1},options:{deadlineMs:2000}})
   expect(r.status).toBe(subject==='S'?'GREEN':'RED')
  }
 },30000)
 it('scopes a weekly repeat to the configured section subject and semester',async()=>{
  const override={sectionId:'A',subjectId:'S',semester:'IV',maxWeeklyRepeats:1,excludedDays:['TUE']}
  for (const rule of [override,{...override,sectionId:'OTHER'},{...override,subjectId:'OTHER'},{...override,semester:'VI'},{...override,maxWeeklyRepeats:0}]) {
   const r=await runOrToolsSolver({faculty,sections:[{id:'A',name:'A',year:'Year 2',semester:'IV',studentCount:30}],
    units:Array.from({length:5},(_,i)=>({unitId:String(i),sectionId:'A',courseId:'S',facultyIds:['F'],blockType:'THEORY' as const,length:1,isCore:true,allowedSlots:['MON:1','MON:3','WED:1','THU:2','FRI:3']})),
    config:{...defaultScheduleConfig(),theorySpreadOverrides:[rule]},labs:[],unavailability:[],fixedAssignments:[],pinnedSlots:[],options:{deadlineMs:2000}})
   expect(r.status).toBe(rule===override?'GREEN':'RED')
   if(r.status==='GREEN') {
    expect(r.assignments.filter(a=>a.day==='TUE')).toHaveLength(0)
    expect(r.assignments.filter(a=>a.day==='MON')).toHaveLength(2)
   }
  }
 },60000)
 it('permits P6 before a pinned lab only for fourth year with the policy enabled',async()=>{
  for (const [year,enabled,pinned] of [['Year 4',true,true],['Year 4',false,true],['Year 3',true,true],['Year 4',true,false]] as const) {
   const lab={...row(7,8),sectionId:'B',courseId:'LAB',subjectId:'LAB',blockType:'LAB' as const}
   const r=await runOrToolsSolver({faculty,sections:[{id:'A',name:'A',year,semester:year==='Year 4'?'VIII':'VI',studentCount:30},{id:'B',name:'B',year:'Year 3',semester:'VI',studentCount:30}],
    units:[{unitId:'T',sectionId:'A',courseId:'S',facultyIds:['F'],blockType:'THEORY' as const,length:1,allowedSlots:['MON:6']},...(!pinned?[{unitId:'L',sectionId:'B',courseId:'LAB',facultyIds:['F'],blockType:'LAB' as const,length:2,allowedSlots:['MON:7','MON:8']}]:[])],
    config:{...defaultScheduleConfig(),maxConsecutiveTheoryPeriods:2,allowFourthYearP6BeforePinnedLab:enabled},labs:[],unavailability:[],fixedAssignments:pinned?[lab]:[],pinnedSlots:[],options:{deadlineMs:2000}})
   expect(r.status).toBe(year==='Year 4' && enabled && pinned?'GREEN':'RED')
  }
 },30000)
 it('allows only the daily overload already forced by pins',()=>{
  expect(teacherWeekConflicts([row(1,6)],faculty,[row(1,6)])).toEqual([])
  expect(teacherWeekConflicts([row(1,6),row(7,7)],faculty,[row(1,6)]).some(c=>c.message.includes('Daily maximum'))).toBe(true)
 })
 it('requires both adjacent periods free for an unpinned P4 P5 pair',()=>{
  expect(teacherWeekConflicts([row(4,5)],faculty,[])).toEqual([])
  expect(teacherWeekConflicts([row(3,5)],faculty,[])).toHaveLength(1)
  expect(teacherWeekConflicts([row(4,6)],faculty,[])).toHaveLength(1)
 })
 it('counts co-teachers and allows only one unpinned P4 P5 day',()=>{
  const rows=[{...row(4,5),facultyId:'OTHER',partnerFacultyId:'F'}, {...row(4,5),day:'TUE',facultyId:'OTHER',partnerFacultyId:'F'}]
  expect(teacherWeekConflicts(rows,faculty,[])).toHaveLength(1)
 })
 it('solves five core lessons once each day',async()=>{
  const r=await runOrToolsSolver({faculty,sections:[{id:'A',name:'A',year:'Year 3',semester:'VI',studentCount:30}],units:Array.from({length:5},(_,i)=>({unitId:String(i),sectionId:'A',courseId:'S',facultyIds:['F'],blockType:'THEORY' as const,length:1,isCore:true})),config:defaultScheduleConfig(),labs:[],unavailability:[],fixedAssignments:[],pinnedSlots:[],options:{deadlineMs:2000}})
  expect(r.status).toBe('GREEN');expect(new Set(r.assignments.map(a=>a.day)).size).toBe(5)
 },30000)

 it('keeps both lab teachers on the same session',async()=>{
  const r=await runOrToolsSolver({
    faculty:[...faculty,{...faculty[0],id:'G'}],
    sections:[{id:'A',name:'A',year:'Year 3',semester:'VI',studentCount:30}],
    units:[{unitId:'LAB',sectionId:'A',courseId:'S',facultyIds:['F','G'],blockType:'LAB',length:2,labIds:['ROOM']}],
    config:defaultScheduleConfig(),labs:[{id:'ROOM',name:'Room',capacity:40}],
    unavailability:[],fixedAssignments:[],pinnedSlots:[],options:{deadlineMs:2000},
  })
  expect(r.status).toBe('GREEN')
  expect(r.assignments).toHaveLength(1)
  expect(new Set([r.assignments[0].facultyId,r.assignments[0].partnerFacultyId])).toEqual(new Set(['F','G']))
 },30000)
 it('rejects splitting theory between teachers to evade availability',async()=>{
  const config={...defaultScheduleConfig(),workingDays:['MON','TUE'],periods:defaultScheduleConfig().periods.slice(0,1)}
  const r=await runOrToolsSolver({
    faculty:[...faculty,{...faculty[0],id:'G'}],
    sections:[{id:'A',name:'A',year:'Year 3',semester:'VI',studentCount:30}],
    units:[0,1].map(i=>({unitId:String(i),sectionId:'A',courseId:'S',facultyIds:['F','G'],blockType:'THEORY' as const,length:1})),
    config,labs:[],unavailability:[{facultyId:'F',day:'TUE',period:1},{facultyId:'G',day:'MON',period:1}],
    fixedAssignments:[],pinnedSlots:[],options:{deadlineMs:2000},
  })
  expect(r.status).toBe('RED')
 },30000)

 it('permits the authorized fourth-year triple and rejects it in third year',async()=>{
  for (const start of [1,4,5]) for (const year of ['Year 4','Year 3']) {
   const r=await runOrToolsSolver({
    faculty,sections:[{id:'A',name:'A',year,semester:year==='Year 4'?'VIII':'VI',studentCount:30}],
    units:[0,1,2].map(i=>({unitId:String(i),sectionId:'A',courseId:'S',facultyIds:['F'],blockType:'THEORY' as const,length:1,allowedSlots:[0,1,2].map(offset=>`MON:${start+offset}`)})),
    config:defaultScheduleConfig(),labs:[],unavailability:[],fixedAssignments:[],pinnedSlots:[],options:{deadlineMs:2000},
   })
   expect(r.status).toBe(year==='Year 4'?'GREEN':'RED')
  }
 },30000)

 it('raises only the fourth-year Mon Tue daily limit to the required minimum',()=>{
  const fourth=[{...row(1,5),sectionId:'IV'}, {...row(1,5),sectionId:'IV',day:'TUE'}]
  const pinned=[{...row(6,7),day:'TUE'}]
  const rows=[...fourth,...pinned]
  const conflicts=teacherWeekConflicts(rows,faculty,pinned,fourth)
  expect(conflicts.some(c=>c.message.includes('Daily maximum is 6'))).toBe(true)
  const ordinary=teacherWeekConflicts(rows,faculty,pinned)
  expect(ordinary.some(c=>c.message.includes('Daily maximum is 5'))).toBe(true)
  const thirteen=[...pinned,row(6,6)]
  const allowed=teacherWeekConflicts([...fourth,...thirteen],faculty,thirteen,fourth)
  expect(allowed.some(c=>c.message.includes('Daily maximum'))).toBe(false)
 })

 it('reports incompatible daily load and core spread with five Tuesday pinned periods',async()=>{
  const r=await runOrToolsSolver({
    faculty,sections:[{id:'A',name:'A',year:'Year 2',semester:'IV',studentCount:30}],
    units:Array.from({length:5},(_,i)=>({unitId:String(i),sectionId:'A',courseId:'ML',facultyIds:['F'],blockType:'THEORY' as const,length:1,isCore:true})),
    config:defaultScheduleConfig(),labs:[],unavailability:[],pinnedSlots:[],
    fixedAssignments:[{...row(1,3),courseId:'LAB1',day:'TUE',blockType:'LAB'},{...row(7,8),courseId:'LAB2',day:'TUE',blockType:'LAB'}],
    options:{deadlineMs:2000},
  })
  expect(r.status).toBe('RED')
  expect(r.provenInfeasible).toBe(true)
  expect(r.conflicts.some(c=>c.facultyId==='F' && c.day==='TUE')).toBe(true)
  expect(r.conflicts.some(c=>c.sectionId==='A')).toBe(true)
 },30000)

 it('applies a configured daily limit only to its teacher and day',()=>{
  const limits={F:{TUE:6}}
  const daily=(id:string,day:string,n:number)=>({...row(1,n),facultyId:id,day})
  const teachers=[...faculty,{...faculty[0],id:'G'}]
  const check=(id:string,day:string,n:number)=>teacherWeekConflicts([daily(id,day,n)],teachers,[],[],new Map(),{},limits).filter(c=>c.message.includes('Daily maximum'))
  expect(check('F','TUE',6)).toHaveLength(0)
  expect(check('F','TUE',7)).toHaveLength(1)
  expect(check('F','WED',6)).toHaveLength(1)
  expect(check('G','TUE',6)).toHaveLength(1)
 })
})
