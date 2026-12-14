import {describe,it,expect} from 'vitest'
import {expandRequirements} from '../src/solver/expand.js'
import {independentValidate} from '../src/solver/validator.js'
import {runOrToolsSolver} from '../src/solver/pySolverBridge.js'
import {defaultScheduleConfig} from '../src/utils/grid.js'
import type {Assignment,Subject,Section,SectionSubject,TeachingAssignment,Faculty} from '../src/types.js'

const subjects:Subject[]=[{id:'PROJECT',code:'PROJECT',name:'Project Work',category:'PROJECT',deliveryType:'THEORY',theoryPeriods:4,labPeriods:0,theoryBlock:2}]
const sections:Section[]=[{id:'A',name:'A',year:'Year 4',semester:'VIII'}]
const sectionSubjects:SectionSubject[]=[{id:1,sectionId:'A',subjectId:'PROJECT',theoryPeriods:4,labPeriods:0}]
const teachingAssignments:TeachingAssignment[]=[{id:1,sectionSubjectId:1,facultyId:'F',component:'THEORY'}]
const faculty:Faculty[]=[{id:'F',name:'Teacher',maxDailyPeriods:5,maxWeeklyPeriods:25}]
const config={...defaultScheduleConfig(),semesterDays:{VIII:['MON','TUE']},enforceNoLabBreakCrossing:false}
const units=()=>expandRequirements({sectionSubjects,subjects:new Map(subjects.map(s=>[s.id,s])),teachingAssignments,faculty:new Map(faculty.map(f=>[f.id,f])),labsBySubject:new Map()})
const validate=(assignments:Assignment[])=>independentValidate({assignments,subjects,sections,sectionSubjects,teachingAssignments,faculty,config,labs:[],unavailability:[],labsBySubject:new Map()})

describe('syllabus theory block requirements',()=>{
 it('uses the approved extra P4/P5 block only on its specified day and semester',async()=>{
  for (const [day,semester] of [['MON','VIII'],['TUE','VIII'],['MON','VI']]) {
   const fixedAssignments:Assignment[]=['WED','FRI'].map(day=>({sectionId:'B',courseId:'LAB',facultyId:'F',day,startPeriod:4,endPeriod:5,blockType:'LAB'}))
   const result=await runOrToolsSolver({units:units().slice(0,1).map(u=>({...u,allowedSlots:['MON:4','MON:5']})),sections:[...sections,{id:'B',name:'B',year:'Year 3',semester:'VI'}],faculty,
    config:{...config,additionalP45Blocks:[{sectionId:'A',semester,day,facultyIds:['F']}]},labs:[],unavailability:[],fixedAssignments,pinnedSlots:[],options:{deadlineMs:2000}})
   expect(result.status).toBe(day==='MON' && semester==='VIII'?'GREEN':'RED')
  }
 },30000)
 it('expands four Project Work periods into two two-period units',()=>{
  expect(units().map(u=>u.length)).toEqual([2,2])
 })
 it('rejects four single Project Work periods even when weekly coverage is correct',()=>{
  const rows:Assignment[]=['MON','TUE'].flatMap(day=>[1,3].map(p=>({sectionId:'A',sectionSubjectId:1,subjectId:'PROJECT',courseId:'PROJECT',facultyId:'F',day,startPeriod:p,endPeriod:p,blockType:'THEORY'})))
  expect(validate(rows).some(c=>c.message.includes('syllabus theory blocks 2+2'))).toBe(true)
 })
 it('schedules and validates two continuous blocks on different days',async()=>{
  const result=await runOrToolsSolver({units:units(),sections,faculty,config,labs:[],unavailability:[],fixedAssignments:[],pinnedSlots:[],options:{deadlineMs:2000}})
  expect(result.status).toBe('GREEN')
  expect(result.assignments.map(a=>a.endPeriod-a.startPeriod+1)).toEqual([2,2])
  expect(new Set(result.assignments.map(a=>a.day)).size).toBe(2)
  expect(validate(result.assignments)).toEqual([])
 },30000)
 it('never lets a theory block cross lunch even when labs may cross breaks',async()=>{
  const result=await runOrToolsSolver({units:units().slice(0,1).map(u=>({...u,allowedSlots:['MON:5','MON:6']})),sections,faculty,config,labs:[],unavailability:[],fixedAssignments:[],pinnedSlots:[],options:{deadlineMs:2000}})
  expect(result.status).toBe('RED')
 },30000)
})
